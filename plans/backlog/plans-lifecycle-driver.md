---
id: dpgx0454
next_action: Answer the nine open decisions in this plan (each has a recommendation), then run /plan-promote on it.
blocked_by: []
depends_on: []
related: ["0ji5jg0", "h7c3pz5k", "f0jwe76j", "kqgr1d65", "txhlglk", "57sy12d1", "aai90j9l"]
reviewed_commit: a97550819f40cf106cc3b2a2d8e0182a37841a7f
worktree:
---

# One Command Carries a Plan From Backlog to Your Approval

## Summary

Taking one plan from backlog to completed costs the owner five typed commands, an approval, and a
merge, each in a session the owner opens and watches. This plan adds a **plan driver**: one command,
`roborepo plans drive <plan>`, that runs the promote, execute, and review stages one after another,
each in a fresh unattended session, and stops only when something needs the owner. After the owner
approves and merges, the driver runs the close stage.

Everything that needs the owner lands in one **queue**, with enough in each item to decide it
without opening the session.

The plan serves goal 4 (agents reach the user only for a decision) and goal 6 (procedure lives in
code) in `docs/internal/project-goals.md`. The Friction Reduction Ledger names this as its end
state: an orchestrator that triggers every automated step.

Nine choices between real alternatives are recorded under [Open decisions](#open-decisions), each
with a recommendation. The design below is written to the recommended answers so it can be read as
one whole; a different answer changes the section its row names.

## Terms

| Term | Meaning |
| --- | --- |
| Stage | One plan command run to its end: `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close` |
| Driver | The code that decides which stage a plan needs next, starts it, waits for it, and decides whether to go on |
| Stop | A point where a stage ends and waits for a person |
| Queue item | One thing waiting on the owner: a decision, an approval, a check only a person can make, a merge, or a failure |
| Queue | Every open queue item across plans, shown in one list |
| Unattended session | A harness session started with a prompt and no person attached. It cannot ask a question, so anything it would ask must be written down |
| Driven run | A stage session the driver started, as opposed to one the owner typed |
| Harness | An agent CLI RoboRepo configures: Claude Code, Codex, OpenCode |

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

Facts the design rests on, read at `main` commit `a9755081`:

| Area | Today |
| --- | --- |
| Chaining | Every stage skill forbids starting the next: "Never invoke `/plan-execute` yourself" (`plan-promote/SKILL.md`), "Never invoke the next command" (`plan-execute/SKILL.md`), and the same in `plan-review` and `plan-close` |
| Next stage | `stepsByFolder` in `modules/plan-suite/report-lines.mjs` already computes the next command from the folder, approval state, and landing. `plans report --json` is accepted and ignored, so nothing outside a session can read it |
| Starting sessions | No command starts one. Claude and Codex providers declare a headless template (`headlessPromptArgs` in `globals/harnesses/<harness>/provider.json`: `claude -p -- {prompt}`, `codex exec --skip-git-repo-check -- {prompt}`). OpenCode declares none. The only production caller is a 60-second telemetry read in `scripts/cli/telemetry.mjs` |
| Blocked questions | `/plan-execute` writes them to the plan's `## Open Questions` and asks them together at the end. No code parses that section. `/plan-promote` asks its questions in chat only, so an unattended run would lose them |
| Approval | `/plan-review` asks the owner in the session, then records the answer with `roborepo plans approve <plan> --commit <sha> --confirmed-by <who>`. The command accepts any non-empty name and is on the agent allow list (`manifests/inventory/agent-permissions.json`); only skill text stops an agent from approving |
| Merge | The owner merges. `gh pr merge` is denied to agents, and GitHub refuses a merge from the bot account |
| Knowing a merge happened | `roborepo plans landed <plan> --json` reads it on demand. Nothing watches for it: there is no daemon or scheduler, and the portal refreshes pull request state only when a page asks, at most once a minute |
| Owner queue | None. Home lists Active and Review plans with a button that copies the next prompt (`portal/home/`). Session titles carry the ✅ 🟡 ⛔ mark, on Claude only |
| Limits | The validation loop's pass limit and the three-fix CI limit are skill text. There is no token budget, session timeout, or runaway stop |
| Telemetry | Hooks record each prompt with a 200-character preview, session id, repo, branch, and tokens (`scripts/cli/telemetry-capture.mjs`). No record carries a plan id, a stage, or who started the session |

### Where a stage stops for a person today

The stops below come from reading the four stage skills and their references under
`globals/packages/plan-suite/skills/`. They are sorted by what the driver does with them.

**Kept: a real decision.** Each becomes a queue item.

| Stage | Stop |
| --- | --- |
| Promote | A material tradeoff in the plan; a split of the plan's scope; a conflict with another plan |
| Execute | A blocked decision between alternatives; a requirement still failing after three blocking validation passes; a merge conflict outside the plan's scope; a review comment only the owner can decide |
| Review | A finding escalated to the owner; a check that needs human judgment; a scope change that reopens the plan; **the approval**; re-approval after authored changes |
| Between review and close | **The merge** |
| Close | A post-merge run after the merge changed permissions or hooks; a post-merge check that is destructive or needs a person; waiving an unrelated failing test; choosing to archive instead |

**Removed: a procedural stop.** Code can decide these, so the driver does.

| Stage | Stop | The driver instead |
| --- | --- | --- |
| Promote → execute → review | The owner pastes the next prompt | Starts the next stage |
| Any | The plan is in the wrong folder for the command | Never starts the wrong command; it reads the folder first |
| Execute | Preflight failed on an active plan in `/plan-review` | Starts `/plan-execute` again, within the attempt limit |
| Review | The base moved and merged cleanly before the merge | Starts `/plan-review` again, which asks nothing |
| Review → close | The owner types `/plan-close` after merging | Starts close when the merge is seen |
| Close | The offer of help after a refusal | Turns the refusal into a queue item |

**Turned into a failure item.** These are procedural, but a person has to repair something first.

| Stage | Stop |
| --- | --- |
| Execute | Start refused or validation failed three times; base is not the remote default branch; recorded worktree missing; push refused; base cannot fast-forward; same CI check red after three fixes; CI running past three hours |
| Review | Base cannot fast-forward; CI blocked |
| Close | Base has no upstream; landing unconfirmed; a post-merge check failed |

**Batched into the approval.** Today these are asked at different moments. In a driven run they
wait and arrive together as one stop: execute's blocked decisions that do not block review,
escalated findings, review comments that need the owner, and the approval itself. A decision that
blocks further work cannot wait; it is its own, earlier item.

Two rules in `plan-review` shape the batch and stay as they are: manual checks are walked one at a
time ("Do not hand the human the open checks as a list"), and approval is not asked while a manual
check is open.

So "stops only at the approval" holds for a plan that raises no blocking decision and needs no
repair. The merge is a second owner action today (see decision 4).

## Goals

- The owner types one command per plan instead of five, and is asked only for decisions, approvals,
  and actions that cannot be undone.
- Each stage runs in a fresh session, so no stage carries another's context.
- Driving is chosen per plan and can end before review, because interface-heavy work gets a manual
  look between execute and review. Both are conditions the owner recorded in "Agents Watch and Fix
  Their Own Pull Requests on Any Harness" (`f0jwe76j`).
- Everything waiting on the owner is in one queue, and an item can be decided from the queue alone.
- An unattended session can never record an approval or answer its own question.
- A stage that errors, loops, or overspends stops and says why.
- The result is measured: owner commands typed per plan, and time spent waiting on the owner.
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
  S[plans drive] --> L{Lock free?}
  L -->|no| X[Exit: already driven]
  L -->|yes| N[Compute next step from the plan store and Git]
  N --> Q{Open queue items?}
  Q -->|yes| W[Print the items and exit]
  Q -->|no| T{Next step}
  T -->|a stage| G{Within attempt and budget limits?}
  G -->|no| F[Record a failure item and exit]
  G -->|yes| R[Start the stage in a fresh unattended session]
  R --> E[Session ends]
  E --> N
  T -->|waiting for the merge| W
  T -->|completed| D[Exit: done]
```

Three properties keep it small:

- **It holds no state of its own about the plan.** Each pass derives the next step from the plan
  store and Git, so a crashed or interrupted drive is resumed by running the same command again.
- **It never trusts what a session says about itself.** After a session ends, the driver reads the
  plan's folder, its sections, its approval state, and landing. A session cannot claim a move the
  store does not show.
- **A stage session never starts another stage.** The skills' "never invoke the next command" rules
  stay. The driver is outside every session.

### New commands

| Command | Does | Writes |
| --- | --- | --- |
| `roborepo plans next <plan> [--json]` | Reports the plan's next step and its open queue items | Nothing |
| `roborepo plans drive <plan> [--until <stage>] [--harness <id>]` | Runs the loop above. `--until execute` ends before review | A run record, and failure items |
| `roborepo plans queue [--json]` | Lists open queue items across the repo's plans | Nothing |
| `roborepo plans answer <plan> <item> --option <key> [--note <text>]` | Records the owner's answer to a decision item | The plan, through the store |

`plans next` is the one home for "what does this plan need": `stepsByFolder` moves behind it, and
`plans report` and the driver both call it. `plans drive --dry-run` prints what it would start.

### Queue items come from the plan

The plan document is the source of truth for anything waiting on the owner. The queue is a view
computed from the store, so it is the same from every checkout and every machine, and it survives a
lost session.

| Item kind | Derived from | Decided with |
| --- | --- | --- |
| Decision | An open entry under `## Open Questions` | `roborepo plans answer` |
| Manual check | An open `## Not tested` or `## Post-merge checks` entry with `Needs a person:` | An interactive `/plan-review` or `/plan-close` session, which walks it as today |
| Approval | A review plan whose `### Result` is complete and whose approval is missing or stale | `roborepo plans approve`, run by the owner |
| Merge | A review plan with a fresh approval that has not landed | The owner's merge |
| Failure | The driver's run record | Repair, then `roborepo plans drive` again |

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

An entry in any other shape is still an item. It is shown whole, and its action is to open the plan.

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
- The approval follows the same path with a different command. A driven `/plan-review` does
  everything up to a complete `### Result` and ends. The owner approves the named commit from the
  queue. When a manual check is open, the item's action is to open an interactive `/plan-review`,
  which walks the checks and asks for approval as it does today.

### An unattended session cannot approve or answer

The driver sets `ROBOREPO_DRIVEN=1` in every session it starts. `plans approve` and `plans answer`
refuse when it is set, and the unattended permission set denies both. This guards against a model
taking a shortcut, not against a hostile process: the environment variable can be unset. Approval
stays unauthenticated beyond that, as it is today.

### Running a stage on each harness

A provider declares an `unattended` block: the argument template, whether the mode refuses what it
cannot ask about, and how to cap a run. The driver starts only a harness whose block says it fails
closed. Adding a harness is a provider change.

| Harness | Headless template today | Fails closed | State for this plan |
| --- | --- | --- | --- |
| Claude | `claude -p -- {prompt}` | Yes: headless mode refuses what it would prompt for (recorded in `f0jwe76j`) | First slice. `--max-turns` is already used by `scripts/test/claude-sandbox-enforcement-check.mjs`. A spend cap flag is not verified |
| Codex | `codex exec --skip-git-repo-check -- {prompt}` | No: checked 2026-10-30, it refuses what its sandbox blocks but runs `ask` commands the sandbox allows | Decision 8 |
| OpenCode | None declared; no `opencode run` call exists in the repo | Not verified | A later slice, after a live check of its non-interactive mode |

The session's prompt is the one `plans report` prints today, so the command, its session title line,
and its plan reference do not change. `/plan-promote` and a first `/plan-execute` start in the
primary checkout; later stages start in the worktree the plan records, which is where
`0ji5jg0` places them too.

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
| A session exits with an error, or ends without moving the plan or writing an item | Exit code; the store looks the same as before the session | Retries the stage once, then records a failure item with the last 40 lines of the session's output |
| A stage repeats | Attempts per stage per plan in the run record; default limit 2 with no new commit and no lifecycle move between them | Records a failure item |
| A stage runs too long | Wall-clock limit per stage | Stops the session it started, by process id, and records a failure item |
| A stage overspends | The harness's own cap where it has one; otherwise the stage's token total in telemetry, read when the session ends | Does not start the next stage; records a failure item naming the spend |
| Two drives on one plan | A claim file with an expiry, the pattern `modules/delivery/follow-up.mjs` uses | The second exits and names the first |
| The driver itself is killed | Nothing to detect | Running `plans drive` again resumes from the store |

The run record lives under the state root at `plans/drive/<plan-id>.json`: one entry per stage
attempt with its harness, session id, start, end, exit, and tokens, plus each failure item. It is
local history and limits, never the plan's state. Limits are settings with defaults (decision 9).

### Measuring the result

Two measures, per completed plan:

| Measure | Before the driver | With the driver |
| --- | --- | --- |
| Owner commands typed | Count telemetry prompt records whose preview starts with a plan command and names the plan. `leadingPlanCommand` and `namedPlans` in `modules/plan-suite/session-title.mjs` already parse this | The same count. Driven prompts are excluded by a new `launchedBy` field on the telemetry record, set from `ROBOREPO_DRIVEN` |
| Time waiting on the owner | The gap from a session's Stop record to the next prompt in that session. An estimate: it cannot tell "needed" from "away" | Exact: from the time an item entered the queue to the time it was answered, from the run record and the plan's commits |

`roborepo plans drive --stats` prints both for the last plans closed, driven and not. Shipping the
first slice records a `change` marker with `roborepo telemetry mark`, so the Telemetry report can
compare before and after. The baseline is computed from existing records before the first slice
merges, and written into this plan's `## Review` evidence.

## Implementation plan

The work is five slices, each one pull request. `/plan-promote` decides whether slices 2 to 5 stay
in this plan or become a series.

### Slice 1: drive promote, execute, and review on Claude

Small enough for one pull request, and useful alone: it removes three of the five typed commands.

- [ ] Add `roborepo plans next <plan> [--json]` on top of `stepsByFolder`, returning the next stage
      and the items derivable today (approval, merge, open `Needs a person:` entries). Make
      `plans report` call it.
- [ ] Add the `unattended` block to the provider schema and the Claude provider; refuse a harness
      without it.
- [ ] Add `roborepo plans drive <plan> [--until <stage>] [--dry-run]`: the loop, the claim file, the
      run record, the attempt limit, and the wall-clock limit. It stops at the first stage that does
      not move the plan, and at the approval.
- [ ] Set `ROBOREPO_DRIVEN=1` in driven sessions; make `plans approve` refuse under it and add the
      deny rule to the unattended permission set.
- [ ] Record `launchedBy` on telemetry prompt records.
- [ ] Add `plans drive --stats` and compute the baseline.
- [ ] Add one sentence to each stage skill: in a driven run, write what you would ask into the plan
      and end.
- [ ] Add the command definitions under `manifests/platform/cli/command-definitions/internal/`.

In this slice the queue is the driver's own output: the stop reason, the items, and the command for
each. Decisions use `## Open Questions` as written today, shown whole.

### Slice 2: structured decisions and the answer command

- [ ] Parse `## Open Questions` entries in the fixed shape; keep unshaped entries as whole items.
- [ ] Add `roborepo plans answer`, refusing under `ROBOREPO_DRIVEN`.
- [ ] `/plan-promote` and a driven `/plan-review` write their questions in the shape.

### Slice 3: one queue

- [ ] Add `roborepo plans queue [--json]` across the repo's plans, with failure items from run records.
- [ ] Add a "Needs you" list to the portal Home page above the plan rows, fed by `GET /api/home`,
      each item with its fields and a copy button for its command.

### Slice 4: close after the merge

- [ ] The portal server checks landing for driven, approved review plans and starts `plans drive`.
- [ ] Driven `/plan-close` writes its decisions as items.

### Slice 5: spend limits and more harnesses

- [ ] Token limit per stage, from the harness cap or telemetry.
- [ ] Codex and OpenCode, per decision 8 and a live check of each mode.

## Validation

Checks are scripted tests under `scripts/test/`, using a throwaway repo with a local bare remote
and a fake harness executable, so no test spends tokens or reaches GitHub.

| Behavior | Check |
| --- | --- |
| `plans next` names the right stage for each folder and approval state | Table-driven test over fixture plans, comparing JSON output |
| A drive runs promote, execute, review in order, each as a new process | The fake harness logs each invocation and applies the stage's store move; the test asserts the order and three distinct process ids |
| The drive stops at the approval and never approves | After the drive, `plans approval --json` reads `missing`, and a fake harness that calls `plans approve` gets a refusal |
| A stage that moves nothing is retried once, then becomes a failure item | Fake harness that exits 0 without changing the store |
| The attempt limit and the wall-clock limit stop a run | Fake harness that loops; fake harness that sleeps |
| A second drive on the same plan exits | Two drives started together |
| `--until execute` ends before review | Assert the last invocation |
| A killed drive resumes | Kill after the first stage, run again, assert it starts at the second |
| `plans answer` moves an entry to the Decision Log and refuses in a driven session | Store content after the command; refusal with the variable set |
| Driven prompts are not counted as owner commands | Telemetry record carries `launchedBy`, and `--stats` excludes it |
| Home lists queue items | Portal browser test asserting the list by role and name |

Tier: this adds commands, a provider schema field, a permission rule, and a telemetry field, so
each slice runs the affected flows' tests plus the repo's health check, and CI runs the full gate.

One live run per slice, on a real small plan, is recorded as evidence. The owner's judgment of
whether a queue item was decidable without opening the session is a `## Not tested` entry for
`/plan-execute` to write, since only a person can judge it.

**Done** for the whole plan: a plan with no blocking question goes from backlog to completed with
one typed command, one approval, and one merge, and `plans drive --stats` shows fewer owner commands
per plan than the baseline.

## Risks

| Risk | Mitigation |
| --- | --- |
| An unattended session does damage nobody sees | It runs under the same hooks, push guard, and sandbox as any session, at a permission set that denies what it cannot ask about; only fail-closed harnesses are driven |
| A model answers or approves for the owner | The refusal under `ROBOREPO_DRIVEN` and the deny rule. Not proof against a hostile process; stated above |
| Batched decisions make a worse approval | Blocking decisions are never batched, and manual checks keep their one-at-a-time walk |
| A question written badly cannot be decided from the queue | The fixed shape, and the owner's check in each slice's live run |
| Unattended runs spend more than watched ones | Attempt, time, and token limits; `--stats` reports tokens per driven plan beside the baseline |
| The stage skills change under this plan | "Plan-Store Commands for Lighter Plan Skills" (`h7c3pz5k`) and the rule-trimming work edit the same skill files; build after them or rebase onto them |
| Worktree cleanup removes a worktree a driven session is using | The claim file is read by the cleanup guard in `modules/repositories/worktree-guards.mjs`; coordinate with "Stale Worktrees Get Cleaned Up During the Workflow" (`aai90j9l`) |

## Relationship to other plans

| Plan | Relationship |
| --- | --- |
| Start and Track Agent Sessions Through T3 Code, Cloudroom or RoboRepo's Own Tools (`0ji5jg0`) | It names this feature auto-queueing and leaves it to a later plan. It plans a session result reported with `plans report --needs-you`; this design derives the same facts from the plan store instead, so neither blocks the other. See decision 2 |
| Plan-Store Commands for Lighter Plan Skills (`h7c3pz5k`) | Moves fixed skill steps into `plans` commands. `plans next` belongs with them; agree on one name before either builds |
| Agents Watch and Fix Their Own Pull Requests on Any Harness (`f0jwe76j`) | Records the owner's two conditions, and the conditions for a watcher. The driver's execute stage relies on its CI wait |
| A current server is running whenever a plan is ready to review (`kqgr1d65`) | Supplies the server address an approval item shows |
| Keep long plan executions moving with guided context compaction (`txhlglk`) | Must not ask the owner mid-run in a driven session |
| Record Permission Requests in Telemetry (`57sy12d1`) | Would capture permission waits, which the waiting-time measure cannot see |

## Open decisions

Each is the owner's. The design above assumes the recommended option.

### 1. What the driver is

| Option | Gains | Costs |
| --- | --- | --- |
| **A. A command that loops in code (recommended)** | No tokens to coordinate; identical on every harness; resumable; testable with a fake harness | No judgment between stages: anything unexpected is a failure item |
| B. A coordinator agent session that starts stage sessions | Can reason about an odd result and try another route | Spends tokens to follow a fixed procedure, which goal 6 assigns to code; depends on each harness's way to start sessions, which only the Claude app has; a long-lived context |
| C. A queue inside the portal server | Starts work with no terminal open | Needs the portal running; puts process control in a web server; larger first slice |

### 2. How stage sessions are started

| Option | Gains | Costs |
| --- | --- | --- |
| **A. The provider's headless template, now (recommended)** | Ships without waiting; Claude's template exists | A second way to start a session until `0ji5jg0` lands; the driver's launch call then moves behind that plan's native orchestrator |
| B. Wait for `0ji5jg0` and use its orchestrators | One launch path; sessions appear in its list; T3 Code and Cloudroom could run stages | The driver waits on a large plan still in backlog, whose first step is a live test |

### 3. Where the approval is given

| Option | Gains | Costs |
| --- | --- | --- |
| **A. A command the owner runs from the queue item; an interactive `/plan-review` only when a manual check is open (recommended)** | One paste for the common case; the walkthrough rule is unchanged | Approval moves out of the conversation, so the item must carry the evidence |
| B. Always open an interactive `/plan-review` to approve | Exactly today's approval | The owner opens a session for every plan |
| C. A button on Home | No terminal | The portal gains its first action that records an approval; needs its own safety review |

### 4. Whether approving also merges

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Keep them separate (recommended for now)** | Nothing new can merge | Two owner actions per plan |
| B. One owner action approves and merges, with the owner's own Git host sign-in | One action per plan; the driver can start close at once, which also settles decision 5 | RoboRepo gains a merge path. It must be reachable only by the owner, never by a session |

### 5. What starts close after the merge

| Option | Gains | Costs |
| --- | --- | --- |
| **A. The portal server checks landing once a minute (recommended)** | No owner action; no tokens | Works only while the portal runs. "Agents Watch and Fix…" ruled out a background poller for fixing pull requests; this one reads landing and starts one command |
| B. The drive command stays running until the merge | No portal needed | A terminal process open for hours or days |
| C. A prompt hook starts it the next time the owner types in any session | Reuses the follow-up hook pattern | Fires only when the owner happens to type; adds a host read to prompts |
| D. The owner runs `plans drive` again | Nothing to build | One typed command remains |

### 6. Where queue items live

| Option | Gains | Costs |
| --- | --- | --- |
| **A. In the plan document; the queue is computed (recommended)** | One source of truth; visible from every machine; survives a lost session | Questions need a fixed shape; each read parses plans |
| B. A local store under the state root | Simple reads; free-form items | A second record that can disagree with the plan; one machine only |

### 7. How a plan opts in

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Per run: the owner types `plans drive`, with `--until` to end early (recommended)** | Meets the owner's condition that driving is not automatic for every plan | One typed command per plan |
| B. A line in the plan's frontmatter | The plan records the intent; a later scheduler could read it | A schema change, which is its own decision |
| C. Every promoted plan is driven | Zero commands | Contradicts the recorded condition |

### 8. Codex before it fails closed

| Option | Gains | Costs |
| --- | --- | --- |
| **A. Do not drive Codex until a mode that refuses is verified (recommended)** | No unattended session runs a command it should have asked about | Claude only at first |
| B. Drive Codex inside its sandbox and accept that `ask` commands run | Two harnesses sooner | Commands the owner's rules mark as ask-first run unasked |

### 9. Default limits

Recommended defaults, all settings: two attempts per stage, 3 hours per stage (the CI wait already
uses that figure), and no token limit until slice 5 measures what a stage normally spends. The
alternative is to choose a token limit now, without data.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Add driving a plan, the queue, and answering an item |
| `docs/user/reference/plans-portal.md` | The Home "Needs you" list |
| `docs/user/reference/roborepo-cli.md` | `plans next`, `drive`, `queue`, `answer` |
| `docs/user/reference/telemetry.md` and `docs/internal/telemetry-internals.md` | The `launchedBy` field |
| `docs/internal/harness-provider-interface.md` | The `unattended` provider block |
| `docs/internal/friction-reduction-ledger.md` | Add this plan to the ranked list; its "one computed waiting-on-the-owner view" topic becomes slice 3 |
