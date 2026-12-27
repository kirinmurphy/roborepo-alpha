---
id: dpgx0454
next_action: Answer the thirteen open decisions in this plan (each has a recommendation), then run /plan-promote on it.
blocked_by: []
depends_on: []
related: ["0ji5jg0", "h7c3pz5k", "f0jwe76j", "kqgr1d65", "57sy12d1", "vttxofoy", "46qth5z8", "permva27"]
reviewed_commit: 69c545ecb63d772f1a2f68b8c26f65f296bc2d60
worktree:
---

# One Command Carries a Plan From Backlog to Your Approval

## Summary

Taking a written plan from backlog to completed costs the owner four typed commands, an approval,
and a merge, each in a session the owner opens and watches. This plan adds a **plan driver**: one command,
`roborepo plans drive <plan>`, that runs the promote, execute, and review stages one after another,
each in a fresh unattended session, and stops only when something needs the owner. After the owner
approves and merges, the driver runs the close stage.

Everything that needs the owner lands in one **queue**, with enough in each item to decide it
without opening the session.

The plan serves goal 4 (agents reach the user only for a decision) and goal 6 (procedure lives in
code) in `docs/internal/project-goals.md`. The Friction Reduction Ledger's end state is "an
orchestrator agent that picks the work and triggers every automated step". This plan builds the
triggering half, as a command; picking the work stays with the owner.

Thirteen choices between real alternatives are recorded under [Open decisions](#open-decisions), each
with a recommendation. The design below is written to the recommended answers so it can be read as
one whole; a different answer changes the design sections that cite that decision.

## Terms

| Term | Meaning |
| --- | --- |
| Plan store | The one copy of every plan, on the `repo-plans` branch, read and changed only through `roborepo plans` commands |
| Approval freshness | Whether an approval still covers the code. `roborepo plans approval` reads `missing` with no approval, `fresh` while only clean merges of the base branch follow the approved commit, and `stale` after any authored commit |
| Stage | One plan command run to its end: `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close` |
| Driver | The code that decides which stage a plan needs next, starts it, waits for it, and decides whether to go on |
| Stop | A point where a stage ends and waits for a person |
| Queue item | One thing waiting on the owner. "Queue items come from the plan" lists the six kinds |
| Queue | Every open queue item across plans, shown in one list |
| Run record | The driver's local file for one plan: each stage attempt with its start, end, exit, and tokens, plus failure items. "Failure handling" gives its location |
| Claim | A small file with an expiry that marks a plan as being driven, so a second drive exits and cleanup keeps the worktree |
| Unattended session | A harness session started with a prompt and no person attached. It cannot ask a question, so anything it would ask must be written down |
| Driven run | A stage session the driver started, as opposed to one the owner typed |
| Harness | An agent CLI RoboRepo configures: Claude Code, Codex, OpenCode |
| Unattended permission set | What a driven session may do: the harness's headless mode under RoboRepo's existing rules, hooks, and sandbox, where anything that would prompt is refused, plus deny rules for `plans approve` and `plans answer`. The deny rules are a new behavior in `manifests/inventory/agent-permissions.json` |
| Preflight | `roborepo plans preflight`: the check that a plan's work is complete before it moves to review |
| `### Result` | The part of a plan's `## Review` record that says the review finished and names the commit it checked. It is separate from the approval |
| Landed | The plan's branch has reached the base branch. `roborepo plans landed` checks it |
| State root | The folder where RoboRepo keeps machine-local state, `~/.roborepo` by default |

## Current state

### How a plan moves today

`manifests/platform/plan-lifecycle.json` declares the folders and the command that owns each move.
Each stage ends by running `roborepo plans report`, which prints a status line (✅ reached its goal,
🟡 awaiting approval, ⛔ did not reach its goal) and the next command as a prompt to paste. The
owner pastes it into a new session.

```mermaid
flowchart LR
  B[backlog] -->|owner types /plan-promote| R[ready]
  R -->|owner types /plan-execute| A[active]
  A -->|same session submits| V[review]
  V -->|owner types /plan-review, then approves| V2[review, approved]
  V2 -->|owner merges the pull request| M[merged]
  M -->|owner types /plan-close| C[completed]
```

Facts the design rests on, read at `main` commit `69c545ec`:

| Area | Today |
| --- | --- |
| Chaining | Every stage skill forbids starting the next: "Never invoke `/plan-execute` yourself" (`plan-promote/SKILL.md`), "Never invoke the next command" (`plan-execute/SKILL.md`), and the same in `plan-review` and `plan-close` |
| Next stage | `stepsByFolder` in `modules/plan-suite/report-lines.mjs` already computes the next command from the folder, approval state, and landing. `plans report --json` is accepted and ignored, so nothing outside a session can read it |
| Starting sessions | No command starts one. Claude and Codex providers declare a headless template (`headlessPromptArgs` in `globals/harnesses/<harness>/provider.json`: `claude -p -- {prompt}`, `codex exec --skip-git-repo-check -- {prompt}`). OpenCode declares none. The only production caller is a 60-second telemetry read in `scripts/cli/telemetry.mjs` |
| Blocked questions | `/plan-execute` writes them to the plan's `## Open Questions` and asks them together at the end. No code parses that section. `/plan-promote` asks its questions in chat only, so an unattended run would lose them |
| Approval | `/plan-review` asks the owner in the session, then records the answer with `roborepo plans approve <plan> --commit <sha> --confirmed-by <who>`. `approvePlan` in `modules/plan-suite/plan-writes.mjs` accepts any non-empty `--confirmed-by` text, and the command is in the allowed `plan-store-commands` group in `manifests/inventory/agent-permissions.json`. So today a session can record a human approval; only skill text says not to |
| Merge | The owner merges. `gh pr merge` is denied to agents, and GitHub refuses a merge from the bot account |
| Knowing a merge happened | `roborepo plans landed <plan> --json` reads it on demand. Nothing watches for it: there is no daemon or scheduler, and the portal refreshes pull request state only when a page asks, at most once a minute |
| Owner queue | None. Home lists Active and Review plans with a button that copies the next prompt (`portal/home/`). Session titles carry the ✅ 🟡 ⛔ mark, on Claude only |
| Limits | The validation loop's pass limit and the three-fix CI limit are skill text. RoboRepo has no token budget, session timeout, or runaway stop. Claude Code 2.1.309 lists `--max-budget-usd <amount>` in `claude --help`; `--max-turns` is passed by `scripts/test/claude-sandbox-enforcement-check.mjs` but is not in that help text. `codex exec --help` lists no spend or turn cap. OpenCode's caps were not checked |
| Development install | In a development install the installed `roborepo` is a link into the checkout. `docs/internal/root-domains.md` states that there an agent's edit to CLI code runs unsandboxed at the next hook or allowed command, and accepts it because "the person at the keyboard is developing RoboRepo". A package install is not affected |
| Permission prompts | `node scripts/dev/count-permission-prompts.mjs --since 2026-12-20 --until 2026-12-26` reports 83 prompts in 30 sessions. The owner allowed 74 of the 83. Separately, 74 of the 83 came from Bash commands, caused by: ask rule 29, push guard 28, delete guard 17. An unattended session cannot be asked, so each prompt would be a refusal |
| Telemetry | Hooks record each prompt with a 200-character preview, session id, repo, branch, and tokens (`scripts/cli/telemetry-capture.mjs`). No record carries a plan id, a stage, or who started the session |

### Where a stage stops for a person today

The stops below come from reading the four stage skills and their references under
`globals/packages/plan-suite/skills/`, sorted by what the person is asked to do.

**A real decision.** A choice between alternatives, an approval, or an action that cannot be undone.

| Stage | Stop |
| --- | --- |
| Promote | A material tradeoff in the plan; a split of the plan's scope; a conflict with another plan |
| Execute | A blocked decision between alternatives; a requirement still failing after three blocking validation passes; a merge conflict outside the plan's scope; a review comment only the owner can decide |
| Review | A finding escalated to the owner; a check that needs human judgment; a scope change that reopens the plan; **the approval**; re-approval after authored changes |
| Between review and close | **The merge** |
| Close | A post-merge run after the merge changed permissions or hooks; a post-merge check that is destructive or needs a person; waiving an unrelated failing test; choosing to archive instead |

**A procedural stop.** The person only carries out a step whose answer code could compute.

| Stage | Stop |
| --- | --- |
| Promote → execute → review | The owner pastes the next prompt |
| Any | The plan is in the wrong folder for the command |
| Execute | Preflight failed on an active plan in `/plan-review`, so the owner runs `/plan-execute` |
| Review | The base moved and merged cleanly before the merge, so the owner reruns `/plan-review` |
| Review → close | The owner types `/plan-close` after merging |
| Close | The offer of help after a refusal |

**A repair.** Procedural, but a person has to fix something first.

| Stage | Stop |
| --- | --- |
| Execute | Start refused or validation failed three times; base is not the remote default branch; recorded worktree missing; push refused; base cannot fast-forward; same CI check red after three fixes; CI running past three hours |
| Review | Base cannot fast-forward; CI blocked |
| Close | Base has no upstream; landing unconfirmed; a post-merge check failed |

Decisions are asked at different moments today: execute asks its blocked decisions at the end of its
run, review asks about escalated findings and review comments as it meets them, and then asks for
the approval. Two rules in `plan-review` govern that last stretch: manual checks are walked one at
a time ("Do not hand the human the open checks as a list"), and approval is not asked while a
manual check is open.

## Goals

- The owner types one command per plan instead of four, and is asked only for decisions, approvals,
  and actions that cannot be undone.
- Each stage runs in a fresh session, so no stage carries another's context.
- Driving is chosen per plan and can end before review, because interface-heavy work gets a manual
  look between execute and review. Both are conditions the owner recorded in "GitHub Integration
  Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness" (`f0jwe76j`).
- Everything waiting on the owner is in one queue, and an item can be decided from the queue alone.
- An approval is something a session cannot produce by running a command, and an unattended
  session cannot answer its own question.
- A stage that errors, loops, or overspends stops and says why.
- The result is measured: owner actions per completed plan and time waiting on the owner, with
  rework after approval as the counterweight.
- A harness joins by declaring it in its provider, with no change to the driver (goal 1).

## Non-goals

- Choosing which plan to work on next, or driving several plans from one command. The owner starts
  each drive. Several drives may run at once on different plans.
- Running `/plan-write`. Creating a plan stays a conversation.
- Agents merging pull requests or approving plans.
- A chat window in the portal, and listing or opening sessions. "Start and Track Agent Sessions
  Through T3 Code, Cloudroom or RoboRepo's Own Tools" (`0ji5jg0`) owns those.
- Changing what any stage checks. The validation loop, preflight, approval freshness, and landing
  gates are untouched.

## Proposed design

### The driver is a loop in code

`roborepo plans drive <plan>` is a command, not an agent. It spends no tokens deciding what comes
next, and it behaves the same under every harness.

```mermaid
flowchart TD
  S[plans drive] -->|checks the claim| L{Lock free?}
  L -->|no| X[Exit: already driven]
  L -->|yes| N[Compute next step from the plan store and Git]
  N -->|reads open items| Q{An item blocks the next step?}
  Q -->|yes| W[Print the items and exit]
  Q -->|no| T{Next step}
  T -->|a stage| G{Within attempt and budget limits?}
  G -->|no| F[Record a failure item and exit]
  G -->|yes| R[Start the stage in a fresh unattended session]
  R -->|waits for| E[Session ends]
  E -->|reads the store again| N
  T -->|waiting for the merge| W
  T -->|completed| D[Exit: done]
```

An item blocks the next step when it is a failure, a decision whose `Blocks:` line names open
work, or the approval or merge the next step needs. A decision that blocks nothing and a manual
check do not end the drive before review. Once `/plan-review` has run at the current commit, an open
decision or manual check ends it: `plans next` returns `owner` for a review plan that has not
landed, whose `### Result` is pending, and that has either kind of item open. That is the approval
stop. A post-merge check never blocks starting `/plan-close`, which is the command that settles it. When
close ends with the plan landed and such a check still open, because it waits on time or needs a
person, the drive ends as `waiting`, never as a failure, and does not start close again by itself.

Three properties keep it small:

- **It holds no state of its own about the plan.** Each pass derives the next step from the plan
  store and Git, so a crashed or interrupted drive is resumed by running the same command again.
- **It never trusts what a session says about itself.** After a session ends, the driver reads the
  plan's folder, its sections, its approval state, and landing. A session cannot claim a move the
  store does not show.
- **A stage session never starts another stage.** The skills' "never invoke the next command" rules
  stay. The driver is outside every session.

### What the driver does with each stop

| Kind of stop today | In a driven run |
| --- | --- |
| A real decision | Becomes a queue item. The stage writes it into the plan and ends |
| A procedural stop | Removed: the driver computes the answer and acts, as the next table shows |
| A repair | Becomes a failure item naming what to fix |

| Procedural stop | The driver instead |
| --- | --- |
| The owner pastes the next prompt | Starts the next stage |
| The plan is in the wrong folder for the command | Never starts the wrong command; it reads the folder first |
| Preflight failed on an active plan | Starts `/plan-execute` again, within the attempt limit |
| The base moved and merged cleanly before the merge | Starts `/plan-review` again, which asks nothing |
| The owner types `/plan-close` after merging | Starts close when the merge is seen |
| The offer of help after a close refusal | Turns the refusal into a queue item |

**Decisions that can wait are batched at the approval stop.** Execute's blocked decisions that do
not block review, escalated findings, and review comments that need the owner are held until the
review has run and are then shown together. A decision that blocks further work cannot wait; it is
its own, earlier item. The two `plan-review` rules about manual checks stay as they are.

The stop takes one of three forms:

| What the review left open | `### Result` | The owner's action |
| --- | --- | --- |
| Nothing but the approval | Complete | Approve on the pull request. One visit |
| A manual check | Pending, as the plan schema requires | Open an interactive `/plan-review`: it walks the checks, completes the Result, and asks for the review on the pull request. One visit |
| An escalated finding or other decision | Pending | Answer it with `roborepo plans answer` and drive again; the next `/plan-review` applies the answer and completes the Result, and the approval follows as a second visit. An interactive `/plan-review` settles both in one sitting instead |

So "stops only at the approval" holds for a plan that raises no blocking decision and needs no
repair. The merge is a second owner action (decision 4).

### New commands

| Command | Does | Writes |
| --- | --- | --- |
| `roborepo plans next <plan> [--json]` | Reports the plan's next step and its open queue items | Nothing |
| `roborepo plans drive <plan> [--until <stage>] [--harness <id>] [--retry] [--dry-run] [--json] [--allow-development-install]` | Runs the loop above. `--until execute` ends before review. `--harness` picks a harness other than the default. `--retry` closes the plan's failure items and resets its attempt counts after a repair. `--dry-run` prints what it would start. The last flag is the override in decision 10 | A run record, and failure items |
| `roborepo plans queue [--json]` | Lists open queue items across the repo's plans | Nothing |
| `roborepo plans answer <plan> <item> --option <key> [--note <text>] [--json]` | Records the owner's answer to a decision item | The plan, through the store |
| `roborepo plans stats [--json]` | Prints the measures and run figures under "Measuring the result" for the last plans closed | Nothing |

`plans next` is the one home for "what does this plan need": `stepsByFolder` moves behind it, and
`plans report`, the queue, and the driver all call it.

Each command's exit code and `--json` carry its result, so the portal and scripts can act on it:

| Command | Exit 0 | Exit 1 | `--json` |
| --- | --- | --- | --- |
| `plans next` | The plan resolves | It does not | `lifecycle`, `next` (`stage` with its command, `owner`, `merge`, or `none`), and `items` |
| `plans drive` | It ended where a drive may end: done, waiting on the owner, or waiting for the merge | A failure item was recorded, another drive holds the plan, or the drive was refused | `state`: `done`, `waiting`, `merge`, `failed`, `busy`, or `refused`, with the items |
| `plans queue` | Always, with or without items | The store cannot be read | The items |
| `plans answer` | The answer was recorded | The item or option does not exist, or the session is driven | The item and the Decision Log entry written |
| `plans stats` | Always | The store or telemetry cannot be read | The measures per plan |

### Queue items come from the plan

The plan document is the source of truth for anything waiting on the owner. The queue is a view
computed from the store, so store-derived items are the same from every checkout and every machine,
and they survive a lost session. Two reads come from outside the store: approval and merge items
need the Git host for the review and for landing, and failure items come from the driver's run
record, on the machine that ran the drive.

| Item kind | Derived from | Decided with |
| --- | --- | --- |
| Decision | An open entry under `## Open Questions` | `roborepo plans answer` |
| Manual check | An open `## Not tested` entry with `Needs a person:` | An interactive `/plan-review` session, which walks it as today |
| Approval | A review plan whose `### Result` is complete and whose approval is missing or stale | The owner's approving review on the pull request (decision 3) |
| Post-merge check | An open `## Post-merge checks` entry on a plan that has landed, whether it waits on time, failed, or needs a person | A check that waits on time or failed: `roborepo plans drive <plan>` once it can run, which starts `/plan-close` again; the item says what it waits on. A check that needs a person: an interactive `/plan-close`, which takes the owner's answer |
| Merge | A review plan with a fresh approval that has not landed | The owner's merge |
| Failure | The driver's run record, on this machine | Repair, then `roborepo plans drive <plan> --retry` |

Decision entries gain a fixed shape so code can read them:

```markdown
## Open Questions

### Q1: Which retry limit applies to uploads?
- Raised by: plan-execute, 2026-12-27
- Blocks: tasks 4 and 5
- Options:
  - A: Keep 3 retries. No behavior change; large uploads still fail on slow links.
  - B: Raise to 5. Fixes slow links; doubles the worst-case wait.
- Recommended: B, because the failures reported are all on slow links.
- Evidence: `npm test -- upload` output, quoted below the entry
```

`Blocks:` reads `nothing` for a decision that can wait for the approval stop. An entry in any other
shape is still an item: it is shown whole, treated as blocking, and its action is to open the plan.

**What an item must contain** to be decided without opening the session:

| Field | Why |
| --- | --- |
| Plan title, stage, and when it was raised | Which work, and how long it has waited |
| The question, in one sentence | What is being decided |
| Each option with its consequence | What choosing it changes |
| A recommendation and its reason | The default, if the owner agrees |
| Evidence: quoted output, a pull request link, a server address | Enough to check the claim without the transcript |
| What it blocks | What starts once it is answered |
| The exact command that answers it | One paste to decide |

An approval item adds the pull request link, the commit under review, the checks that passed and
the ones only observed, and the address of a running server when the plan changed a served page.

### How a question reaches the queue, and how the answer gets back

```mermaid
sequenceDiagram
  participant D as Driver
  participant S as Stage session
  participant P as Plan store
  participant O as Owner
  D->>S: start /plan-execute, unattended
  S->>P: save Q1 under Open Questions
  S-->>D: session ends
  D->>P: read next step and items
  D->>O: queue shows Q1 with options and the answer command
  O->>P: plans answer Q1 --option B
  O->>D: plans drive
  D->>S: start /plan-execute in a fresh session
  S->>P: read the Decision Log, continue
```

- A driven session writes every question into the plan before it ends. `/plan-execute` does this
  today; `/plan-promote` gains the same step, and a driven `/plan-review` writes its escalations
  there instead of asking in chat.
- `plans answer` moves the entry to `## Decision Log`, marked as the owner's decision with the date
  and the chosen option. The next stage session reads the log, which is where `/plan-execute`
  already records owner decisions.
- The approval follows the same path with a different action. A driven `/plan-review` goes as far
  as it can and ends: a complete `### Result` when nothing needs a person, otherwise a pending one
  with the open items written into the plan. The queue item links the pull request and
  names the commit; the owner approves there. When a manual check is open, the item's action is to
  open an interactive `/plan-review`, which walks the checks as it does today.

### Keeping the approval with the owner

Today nothing but skill text separates the owner's approval from a session's: the approve command
takes any name and agents are allowed to run it. A watched session makes that tolerable. An
unattended one does not, so this plan moves the approval to something a session cannot produce by
running a command.

Under the recommended answer to decision 3, a plan with a pull request is approved by an approving
review on that pull request, made by an account on a configured list of approvers, at the commit
`### Result` names. Agents act on the Git host as a separate bot account, which is never on that
list. `roborepo plans approval` reads the review through the Git host provider in `modules/forge/`,
which already reads a pull request's reviews with their author and commit, and applies today's
freshness rule to it. `roborepo plans approve` stays for a plan with no pull request.

Two weaker guards apply as well, and the plan states their limit plainly:

- The driver sets `ROBOREPO_DRIVEN=1` in every session it starts. `plans approve` and
  `plans answer` refuse when it is set, and the unattended permission set denies both.
- **This stops a shortcut, not a determined process.** A session can unset the variable, and a
  command that runs outside the sandbox can do whatever the user's account can.

The review on the pull request raises the bar from "run an allowed command" to "obtain the owner's
Git host credential". Decision 3 says how far that credential is from a session.

### Running a stage on each harness

A provider declares an `unattended` block: the argument template, whether the mode refuses what it
cannot ask about, and how to cap a run. The driver starts only a harness whose block says it fails
closed. Adding a harness is a provider change.

| Harness | Headless template today | Fails closed | State for this plan |
| --- | --- | --- | --- |
| Claude | `claude -p -- {prompt}` | Yes: headless mode refuses what it would prompt for (recorded in `f0jwe76j`) | The first unattended slice. `--max-budget-usd` gives a hard spend cap (decision 9) |
| Codex | `codex exec --skip-git-repo-check -- {prompt}` | No: checked 2026-10-30, it refuses what its sandbox blocks but runs `ask` commands the sandbox allows | Decision 8. No cap flag, so the wall-clock limit is its only stop |
| OpenCode | None declared in its provider | No: `globals/harnesses/opencode/plugin/roborepo-plugin.mjs` notes that an unattended `opencode run --auto` "approves any ask a policy did not mark as required". `f0jwe76j` records a live `opencode run` on 2026-12-20 | Decision 8 |

The session's prompt is the one `plans report` prints today, so the command, its session title line,
and its plan reference do not change. `/plan-promote` and a first `/plan-execute` start in the
primary checkout; later stages start in the worktree the plan records, which is where
"Start and Track Agent Sessions…" (`0ji5jg0`) places them too.

### A driven stage writes for the driver, not for a reader

Every stage skill ends with the closing report from `/plan-write`'s
`references/completion-report.md`: it runs `roborepo plans report`, writes the report, starts a
fresh-context checker agent to test the report's terms, rewrites up to twice, and marks the session
title. In a driven run nobody reads that report. The driver reads the plan store, and the owner
reads queue items.

So a driven stage ends after its last store write. It skips the closing report, the checker agent,
and the title mark. Whatever the owner must read goes into the plan as a queue item, and the item
fields above are where reader quality is spent. The saving is the tokens of one report, one extra
agent, and up to two rewrites per stage; it is not measured yet, and `plans stats` reports tokens
per stage so it can be. Decision 12 covers whether this starts with the first unattended slice.

This needs one conditional sentence in each stage skill and in `completion-report.md`, keyed on
`ROBOREPO_DRIVEN`. A stage the owner typed reports as it does today.

### Driving from a development install

In a development install a driven session could edit CLI code that the next allowed command runs
outside the sandbox. Under the recommended answer to decision 10, `plans drive` copies the CLI to a
folder agents cannot write when the drive starts, the way `scripts/cli/hook-snapshot.mjs` already
copies the hooks' policy, and puts that copy first on the driven session's path. The drive refuses
when it cannot make the copy. A package install needs none of this.

With the copy in place, a development install is driven through it with no extra flag.
`--allow-development-install` drives without the copy: it is the only way to drive this repo's
plans before the copy is built, and afterwards the way past a refusal when the copy cannot be made.

### What triggers close after the merge

`plans drive` ends at "waiting for the merge" with a merge item in the queue. Something must run it
again once the pull request merges. The recommended trigger is the portal server: while it runs, it
checks `plans landed` for each approved review plan that was driven, once a minute, and starts
`plans drive` for one that landed. The check is code and spends no tokens. With the portal stopped,
the merge item stays in the queue and its action is `roborepo plans drive <plan>`.

A driven `/plan-close` that meets one of close's real decisions writes it as an item and ends.

### Failure handling

| Failure | Detected by | The driver |
| --- | --- | --- |
| A session exits with an error, or ends without moving the plan or writing an item. A close that leaves a post-merge check open is waiting, not this | Exit code; the store looks the same as before the session | Retries the stage once, then records a failure item with the last 40 lines of the session's output |
| A stage repeats | Attempts per stage per plan in the run record; default limit 2 with no new commit and no lifecycle move between them. A close attempt that ended waiting on a post-merge check is not counted | Records a failure item |
| A stage runs too long | Wall-clock limit per stage, longer than the 3-hour CI wait a stage can contain | Stops the session it started, by process id, and records a failure item |
| A stage overspends | The harness's own cap where it has one; otherwise the stage's token total in telemetry, read when the session ends | Does not start the next stage; records a failure item naming the spend |
| Two drives on one plan | A claim file with an expiry, the pattern `modules/delivery/follow-up.mjs` uses | The second exits and names the first |
| The driver itself is killed | Nothing to detect | Running `plans drive` again resumes from the store |

A failure item stays open until the owner runs the drive with `--retry`, which closes the plan's
failure items and resets its attempt counts. Without `--retry`, a drive on a plan with an open
failure item starts nothing and shows the item, so a drive started by the portal never retries a
failure.

The run record lives under the state root at `plans/drive/<plan-id>.json`: one entry per stage
attempt with its harness, session id, start, end, exit, and tokens, plus each failure item. It is
local history and limits, never the plan's state. Limits are settings with defaults (decision 9).

### Measuring the result

Two headline measures and one counterweight, per completed plan:

| Measure | What it counts | Source |
| --- | --- | --- |
| **Owner actions** | Every act the plan needed from the owner: plan commands typed, items answered, approvals, merges | Typed commands: telemetry prompt records whose preview starts with a plan command and names the plan, which `leadingPlanCommand` and `namedPlans` in `modules/plan-suite/session-title.mjs` already parse. Driven prompts are excluded by a new `launchedBy` field on the telemetry record, set from `ROBOREPO_DRIVEN`. It takes the name and values (`person`, `queue`) that "Start and Track Agent Sessions…" (`0ji5jg0`) plans for its session record, so the two agree. Answers: the plan store's history. Approvals and merges: the pull request's reviews and merge, read through the Git host provider; `plans approve` commits for a plan with no pull request |
| **Time waiting on the owner** | How long the plan sat needing the owner | Before the driver, an estimate: the gap from a session's Stop record to the next prompt in it, which cannot tell "needed" from "away". With the queue, exact: from the commit that added an item to the commit or review that settled it |
| Rework after approval (counterweight) | Whether less owner attention let worse work through: approvals given more than once, plans reopened from review, and authored commits after the first approval | Re-approvals: approver reviews at more than one commit on the pull request. Reopens: the plan store's history. Commits after approval: the freshness check in `modules/plan-suite/review-freshness.mjs` |

Fewer owner actions with more rework is not a win, so the three are always shown together.

`roborepo plans stats` prints them for the last plans closed, driven and not. For a driven plan it
adds three run figures, so a change in the measures can be explained: tokens per stage and failure
items per stage, both from the run record, and decisions raised, from the plan store's history. Shipping the
first unattended slice records a `change` marker with `roborepo telemetry mark`, so the Telemetry
report can compare before and after. The baseline is computed from existing records in slice 1 and
written into this plan's `## Review` evidence.

## Implementation plan

Six slices, each one pull request, in the recommended order. `/plan-promote` decides whether
slices 2 to 6 stay in this plan or become a series.

The read-only parts come first. They change nothing a session can do, they are useful the day they
merge (two plans in review today are merged and waiting on post-merge checks, and nothing lists
that), and they put the approval boundary in place before any session runs unattended.

### Slice 1: see what needs you, and move the approval

- [ ] Add `roborepo plans next <plan> [--json]` on top of `stepsByFolder`, returning the next stage
      and the plan's open items. Make `plans report` call it.
- [ ] Add `roborepo plans queue [--json]` across the repo's plans: approval, merge, manual check,
      and post-merge check items, plus `## Open Questions` entries shown whole.
- [ ] Put the approval boundary in place, per decision 3: read the approving review through the Git
      host provider, add the list of approver accounts, and keep `plans approve` for plans with no
      pull request. Update `/plan-review` to ask for the review.
- [ ] Add `roborepo plans stats` with the three measures, and record the baseline.
- [ ] Add the command definitions under `manifests/platform/cli/command-definitions/internal/`.

### Slice 2: drive promote, execute, and review on Claude

- [ ] Add the `unattended` block to the provider schema and the Claude provider, with its spend
      cap; refuse a harness without it.
- [ ] Add `roborepo plans drive <plan> [--until <stage>] [--harness <id>] [--retry] [--dry-run] [--json] [--allow-development-install]`:
      the loop, the claim file, the
      run record, the attempt limit, the wall-clock limit, and the spend cap. It stops when a stage,
      after one retry, does not move the plan, and at the approval.
- [ ] Set `ROBOREPO_DRIVEN=1` in driven sessions; make `plans approve` refuse under it and add the
      deny rule to the unattended permission set.
- [ ] Refuse a development install unless `--allow-development-install` is passed, then build the
      CLI copy for driven runs, per decision 10. If the copy makes this slice too large for one pull
      request, `/plan-promote` moves it to its own slice, and the override stays until it lands.
- [ ] Extend `plans stats` with the run figures.
- [ ] Add failure items from run records to `plans queue`.
- [ ] Record `launchedBy` on telemetry prompt records.
- [ ] In each stage skill: in a driven run, write what you would ask into the plan and end; skip
      the closing report, per decision 12.
- [ ] Teach the worktree removal guard to keep a worktree a live drive has claimed.

### Slice 3: structured decisions and the answer command

- [ ] Parse `## Open Questions` entries in the fixed shape; keep unshaped entries as whole items.
- [ ] Add `roborepo plans answer`, refusing under `ROBOREPO_DRIVEN`, with its deny rule in the
      unattended permission set.
- [ ] `/plan-promote` and a driven `/plan-review` write their questions in the shape.

### Slice 4: the queue on Home

- [ ] Add a "Needs you" list to the portal Home page above the plan rows, fed by `GET /api/home`,
      each item with its fields and a copy button for its command, with failure items from run
      records.

### Slice 5: close after the merge

- [ ] The portal server checks landing for driven, approved review plans and starts `plans drive`.
- [ ] Driven `/plan-close` writes its decisions as items.

### Slice 6: more harnesses

- [ ] Codex and OpenCode, per decision 8 and a live check of each mode and its caps.
- [ ] For a harness with no cap flag, read the stage's token total from telemetry when its session
      ends, and stop the drive when it passes the limit.

## Validation

Checks are scripted tests under `scripts/test/`, using a throwaway repo with a local bare remote
and a fake harness executable, so no test spends tokens or reaches GitHub.

| Behavior | Check |
| --- | --- |
| `plans next` names the right stage for each folder and approval state | Table-driven test over fixture plans, comparing JSON output |
| A drive runs promote, execute, review in order, each in a fresh session | The fake harness logs each invocation and applies the stage's store move; the test asserts three invocations in order, none carrying a resume argument |
| `plans queue` lists what waits on the owner | Fixture store with a review plan awaiting approval, an approved plan that has not landed, a plan with an open `Needs a person:` check, a merged plan with an open post-merge check, and a plan with an open question; compare JSON output |
| A review that needs a person ends the drive once | Fixture review plan with a pending `### Result` and an open `Needs a person:` check; the drive exits `waiting`, and a second run starts no stage |
| A decision that blocks nothing does not end the drive | Fixture plan whose execute stage writes a question with `Blocks: nothing`; the drive goes on to review |
| `plans stats` reports time waiting on the owner | Fixture store where an item is added in one commit and answered in a later one; the reported wait equals the gap between the two commit times |
| `plans stats` reports the run figures | Fixture run record with two stages and one failure item; compare JSON output |
| `--harness` picks the harness | Drive with `--harness` naming a second fixture provider; that provider's fake harness logs the invocation |
| A driven session on a development install calls the CLI copy | The fake harness records which `roborepo` its path resolves to; assert the copy, and a refusal when the copy cannot be made |
| Only an approver's review at the reviewed commit approves a plan | The Git host provider's test override returns, in turn: no review, a review by the bot account, an approver's review at an older commit, an approver's review at the reviewed commit. `plans approval --json` reads `fresh` only for the last |
| The drive stops at the approval and never approves | After the drive, `plans approval --json` reads `missing`, and a fake harness that calls `plans approve` gets a refusal |
| A driven session can tell it is driven | The fake harness records its environment; assert `ROBOREPO_DRIVEN=1` |
| A harness with no `unattended` block is refused | Drive with a fixture provider that lacks it; assert exit 1 and `state: refused` |
| A development install whose CLI copy cannot be made is refused without the override | Drive from a fixture install whose command links into the checkout, with the copy's folder unwritable; assert the refusal, then success with `--allow-development-install` |
| A close that must wait is not a failure | Fixture landed plan whose close stage leaves a post-merge check open; the drive exits `waiting` with the item and records no failure item; a second and a third drive each start close again and end the same way |
| A failure item stays until `--retry` | After the retried-once failure, a plain drive starts nothing and exits `failed`; a drive with `--retry` starts the stage again |
| Cleanup keeps a worktree a live drive has claimed | `checkWorktreeRemoval` on a fixture worktree with a current claim, then with an expired one |
| A plan with no pull request is still approved by `plans approve` | Fixture plan with no remote; approve, then `plans approval --json` reads `fresh` |
| A merged, approved, driven plan gets its close started | Portal server test with the landing check stubbed to `landed`; assert one `plans drive` start, and none on the next tick |
| The spend cap reaches the harness | The fake harness logs its arguments; assert the cap flag and value |
| A stage that moves nothing is retried once, then becomes a failure item | Fake harness that exits 0 without changing the store |
| The attempt limit and the wall-clock limit stop a run | Fake harness that loops; fake harness that sleeps |
| A second drive on the same plan exits | Two drives started together |
| `--until execute` ends before review | Assert the last invocation |
| A killed drive resumes | Kill after the first stage, run again, assert it starts at the second |
| `plans answer` moves an entry to the Decision Log and refuses in a driven session | Store content after the command; refusal with the variable set |
| Driven prompts are not counted as owner actions, and rework is counted | Telemetry record carries `launchedBy` and `plans stats` excludes it; the Git host provider's test override returns approver reviews at two commits, and `plans stats` reports one re-approval |
| Home lists queue items | Portal browser test asserting the list by role and name |
| `--dry-run` starts nothing | Drive with `--dry-run`; the fake harness logs no invocation and the store is unchanged |
| A shaped question is read as fields and an unshaped one is kept whole | `plans next --json` over a fixture plan holding one of each |
| The unattended permission set denies `plans approve` and `plans answer` | The generated harness settings for the fixture install contain both deny rules |
| A failure item appears in the queue | After the retried-once failure above, `plans queue --json` lists it |
| A stage over its token limit stops the drive on a harness with no cap flag | Fake harness plus a fixture telemetry record over the limit; assert `state: failed` naming the spend |

Tier: this adds commands, a provider schema field, a permission rule, and a telemetry field, so
each slice runs the affected flows' tests plus the repo's health check, and CI runs the full gate.

One live run per slice, on a real small plan, is recorded as evidence. What a model does in a
driven stage cannot be asserted by a script, so the live run is where it is observed: the stage
wrote its questions into the plan, wrote no closing report, a driven `/plan-close` wrote its
decisions as items, and an interactive `/plan-review` asked for the review on the pull request. The owner's judgment of
whether a queue item was decidable without opening the session is a `## Not tested` entry for
`/plan-execute` to write, since only a person can judge it.

**Done** for the whole plan: with the portal running, a plan with no blocking question goes from
backlog to completed with one typed command, one approval, and one merge, and `plans stats` shows
fewer owner actions
per plan than the baseline with no rise in rework after approval.

## Risks

| Risk | Mitigation |
| --- | --- |
| An unattended session does damage nobody sees | It runs under the same hooks, push guard, and sandbox as any session, at a permission set that denies what it cannot ask about; only fail-closed harnesses are driven |
| A model answers or approves for the owner | Approval moves to a review on the pull request by an approver account (decision 3). The refusal under `ROBOREPO_DRIVEN` and the deny rule stop a shortcut, not a determined process |
| A driven session edits the CLI it then runs outside the sandbox | True of roborepo's own plans on a development install, where the installed command is a link into the checkout. The stated reason for accepting it, a person at the keyboard, does not hold unattended. Decision 10 |
| Unattended runs stop where a watched run would have been asked | 74 of the 83 prompts in the measured week were allowed by the owner; unattended, each is a refusal, and a stage that cannot finish becomes a failure item. `plans stats` reports failure items per driven stage. The causes (ask rule, push guard, delete guard) are work for "Keep local agent work within useful boundaries: Claude" (`46qth5z8`) and "Audit Global Agent Permissions Management" (`permva27`), not a reason to loosen the unattended permission set |
| Batched decisions make a worse approval | Blocking decisions are never batched, and manual checks keep their one-at-a-time walk |
| A question written badly cannot be decided from the queue | The fixed shape, and the owner's check in each slice's live run |
| Unattended runs spend more than watched ones | Attempt, time, and spend limits; `plans stats` reports tokens per stage of a driven plan |
| The stage skills change under this plan | "Plan-Store Commands for Lighter Plan Skills" (`h7c3pz5k`) edits the same skill files, and so does any open change to `globals/packages/plan-suite/skills/`; build after them or rebase onto them |
| Worktree cleanup removes a worktree a driven session is using | Today `checkWorktreeRemoval` in `modules/repositories/worktree-guards.mjs` keeps a worktree for an unclosed plan or a running server and knows nothing of drives. Slice 2 makes it read the drive's claim |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Start and Track Agent Sessions Through T3 Code, Cloudroom or RoboRepo's Own Tools (`0ji5jg0`) | It names this feature auto-queueing and leaves it to a later plan. It leaves that plan four pieces: launching from the CLI, a session result reported with `plans report --needs-you`, `launchedBy`, and an unattended permission level, with its one-session-per-plan rule as the lock. This design derives the session result from the plan store instead, and its `unattended` provider block, unattended permission set, and claim are narrower first versions of the last two. When `0ji5jg0` lands, the driver's launch, permission level, and lock move behind it. See decision 2 |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`) | Moves fixed skill steps into `plans` commands. `plans next` belongs with them; agree on one name before either builds |
| A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) | Adds `roborepo delivery next --json`, which reports one `action` code for a branch. After an execute stage the driver reads it to tell "CI still running" from "stopped", instead of inferring it |
| GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness (`f0jwe76j`) | Records the owner's two conditions, and the conditions for a watcher. The driver's execute stage relies on its CI wait |
| A current server is running whenever a plan is ready to review (`kqgr1d65`) | Supplies the server address an approval item shows |
| Record Permission Requests in Telemetry (`57sy12d1`) | Would capture permission waits, which the waiting-time measure cannot see |

## Open decisions

Each is the owner's. The design above assumes the recommended option.

### 1. What the driver is

| Option | Gains | Costs |
| --- | --- | --- |
| **A. A command that loops in code (recommended)** | No tokens to coordinate; identical on every harness; resumable; testable with a fake harness | No judgment between stages: anything unexpected is a failure item |
| B. A coordinator agent session that starts stage sessions | Can reason about an odd result and try another route | Spends tokens to follow a fixed procedure, which goal 6 assigns to code; depends on each harness's way to start sessions, which only the Claude app has; a long-lived context |
| C. A queue inside the portal server | Starts work with no terminal open | Needs the portal running; puts all process control in a web server; a larger first unattended slice |

### 2. How stage sessions are started

| Option | Gains | Costs |
| --- | --- | --- |
| **A. The provider's headless template, now (recommended)** | Ships without waiting; Claude's template exists | A second way to start a session until `0ji5jg0` lands; the driver's launch call then moves behind that plan's native orchestrator |
| B. Wait for `0ji5jg0` and use its orchestrators | One launch path; sessions appear in its list; T3 Code and Cloudroom could run stages | The driver waits on a large plan still in backlog, whose first step is a live test |

### 3. Where the approval is given

| Option | Gains | Costs |
| --- | --- | --- |
| A. A command the owner runs from the queue item; an interactive `/plan-review` only when a manual check is open | One paste; no Git host needed | A session can run the same command: it takes any name and is on the agent allow list. `ROBOREPO_DRIVEN=1` stops a shortcut, not a determined process |
| B. Always open an interactive `/plan-review` to approve | Exactly today's approval | The owner opens a session for every plan, and the record is still one a session can write |
| C. A button on Home | No terminal | The portal gains its first action that records an approval, on a local server a session can also call |
| **D. The owner's approving review on the pull request, at the reviewed commit, from the owner's own Git host account (recommended)** | A session cannot produce it by running a command: agents act as a separate bot account. The owner approves where the diff, CI, and review comments already are, and can merge on the same page | Needs the Git host reachable to read approval state. Works only where a provider can read reviews: GitHub today. A plan with no pull request falls back to A. Interactive `/plan-review` changes too: it asks for the review instead of an answer in chat. The provider must read a review's state, which it does not read today |

**Could a session reach the owner's Git host credential?** Not from inside the sandbox: it hides
the keychain and stored sign-ins from commands, the bot's token is kept in a separate file for that
reason (`modules/forge/providers/github/agent-identity.mjs`), and a permission rule denies
`gh auth token`. A command that runs outside the sandbox could, and on a development install an
edited CLI runs outside it (decision 10). Where a user's own token is stored depends on their
`gh` setup and was not checked. So D is not absolute; it replaces "run an allowed command" with "take the owner's
credential", which the existing guards are built to prevent.

D is recommended over A because of two facts in the code: any session can record an approval
today, and the only guard A adds is an environment variable. With nobody watching a driven
session, that is too thin for the one stop this plan exists to keep.

### 4. Whether approving also merges

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Keep them separate (recommended for now)** | Nothing new can merge | Two owner actions per plan |
| B. One owner action approves and merges, with the owner's own Git host sign-in | One action per plan; the driver can start close at once, which also settles decision 5 | RoboRepo gains a merge path. It must be reachable only by the owner, never by a session |

### 5. What starts close after the merge

| Option | Gains | Costs |
| --- | --- | --- |
| **A. The portal server checks landing once a minute (recommended)** | No owner action; no tokens | Works only while the portal runs. The portal server starts a process, the cost option 1C was set aside for, here limited to one command on one event. `f0jwe76j` ruled out a background poller for fixing pull requests; this one reads landing and starts one command |
| B. The drive command stays running until the merge | No portal needed | A terminal process open for hours or days |
| C. A prompt hook starts it the next time the owner types in any session | Reuses the follow-up hook pattern | Fires only when the owner happens to type; adds a host read to prompts |
| D. The owner runs `plans drive` again | Nothing to build | One typed command remains |

### 6. Where queue items live

| Option | Gains | Costs |
| --- | --- | --- |
| **A. In the plan document; the queue is computed (recommended)** | One source of truth; visible from every machine; survives a lost session | Questions need a fixed shape; each read parses plans; failure items still come from a local run record |
| B. A local store under the state root | Simple reads; free-form items | A second record that can disagree with the plan; one machine only |

### 7. How a plan opts in

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Per run: the owner types `plans drive`, with `--until` to end early (recommended)** | Meets the owner's condition that driving is not automatic for every plan | One typed command per plan |
| B. A line in the plan's frontmatter | The plan records the intent; a later scheduler could read it | A schema change, which is its own decision |
| C. Every promoted plan is driven | Zero commands | Contradicts the recorded condition |

### 8. Codex and OpenCode before they fail closed

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Drive neither until a mode that refuses is verified for it (recommended)** | No unattended session runs a command it should have asked about | Claude only at first |
| B. Drive them now and accept that `ask` commands run: inside the sandbox on Codex, approved by `--auto` on OpenCode | Three harnesses sooner | Commands the owner's rules mark as ask-first run unasked |

### 9. Default limits

Attempts and time have clear defaults: two attempts per stage, and 6 hours per stage, twice the
3-hour CI wait a stage can contain. Spend is the choice:

| Option | Gains | Costs |
| --- | --- | --- |
| **A. A generous hard spend cap per stage from the first unattended slice (recommended)** | A runaway stage stops by itself. Claude Code's headless mode has `--max-budget-usd` | The figure is set before driven runs are measured, so it is a safety stop, not a tuned budget. Codex has no such flag |
| B. No spend limit until a later slice measures what a stage spends | No guessed number | The first unattended runs have only the wall-clock limit between them and a runaway |
| C. A turn cap instead | Harness-neutral in principle | `--max-turns` is not in the installed Claude's help text, and a turn says little about cost |

A is recommended because the flag exists, so a hard stop costs nothing to add. A starting figure
the owner can derive rather than guess: three times the most expensive `/plan-execute`
session in the last 30 days of telemetry.

### 10. Driving roborepo's own plans from a development install

On a development install a driven session can edit CLI code that the next allowed command runs
outside the sandbox. Other repos are not affected: their sessions cannot write to the install.

| Option | Gains | Costs |
| --- | --- | --- |
| A. Drive only from an installed copy | The CLI a driven session calls is not writable by it | Needs a package install beside the development checkout. A change to the driver cannot be driven until it is released |
| **B. Snapshot the CLI for driven runs (recommended)** | Driven sessions call a copy taken when the drive starts, outside agent-writable folders. `scripts/cli/hook-snapshot.mjs` already does this for hooks | A snapshot mechanism to build and keep current; the driver must refuse when the snapshot is missing |
| C. Accept it for this repo | Nothing to build | Extends a risk that was accepted because a person was at the keyboard to runs where nobody is |

Under B, a drive that cannot use the copy refuses unless the owner passes
`--allow-development-install`, so running without it is a typed choice and never the default. The
same flag is how this repo's plans are driven before the copy is built.

### 11. A new `plans next` command, or a real `plans report --json`

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Add `plans next` (recommended)** | A read with no side effects and no session arguments; one place the report, the queue, and the driver share | One more command, and a name to agree with "Plan-Store Commands for Lighter Plan Skills" (`h7c3pz5k`) |
| B. Make the already-accepted `plans report --json` return the same facts | No new command | `report` stays tied to `--command` and the session-title arguments, which a queue or a portal has no values for |

### 12. Whether driven stages skip the closing report from the first unattended slice

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Skip it from slice 2 (recommended)** | Saves a report, a checker agent, and up to two rewrites per stage. Slice 2 already edits each stage skill to add the driven-run sentence, so no extra files are touched | The saving is unmeasured; `completion-report.md` gains a condition |
| B. Leave the report in; the driver ignores it | Fewer words changed in the stage skills, which collide with `h7c3pz5k` | Every driven stage pays for a report nobody reads until a later slice removes it |

### 13. Whether to build the fixed question shape and `plans answer`

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Build them as slice 3 (recommended)** | A decision is answered with one paste, from the queue, which is the plan's goal for items; exact waiting time per item | A parser, a command, its refusal and deny rule |
| B. Skip them: the owner answers in an interactive session, or edits the plan with `plans save` | Nothing to build | Every decision still opens a session or an editor; waiting time comes only from store commits |

Once slice 2 runs, `plans stats` shows how often driven runs raise decisions, so this can be settled with
data before slice 3 starts.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Add driving a plan, the queue, and answering an item |
| `docs/user/reference/plans-portal.md` | The Home "Needs you" list |
| `docs/user/reference/roborepo-cli.md` | `plans next`, `drive`, `queue`, `answer`, `stats`, and how a plan is approved |
| `docs/internal/root-domains.md` | Driven runs on a development install, per decision 10 |
| `docs/user/reference/telemetry.md` and `docs/internal/telemetry-internals.md` | The `launchedBy` field |
| `docs/internal/harness-provider-interface.md` | The `unattended` provider block |
| `docs/internal/friction-reduction-ledger.md` | Add this plan to the ranked list; its under-discussion topic, one computed "what is waiting on the owner" view across plans, becomes slices 1 and 4 |
