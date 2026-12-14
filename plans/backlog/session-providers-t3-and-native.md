---
id: 0ji5jg0
next_action: Run /plan-promote on this plan; the first implementation step is the Cloudroom live test, because the T3 Code and native Claude live tests already passed.
blocked_by: []
depends_on: []
related: ["plan-session-launching-milestone-1", "plan-session-launching-milestone-2", "plan-session-launching-milestone-3", "96r9wbj0", "jpts45qf"]
reviewed_commit: 693772d791e5ce064fc73d4a16b6354606206c55
worktree:
---
# Start and Track Agent Sessions Through T3 Code, Cloudroom or RoboRepo's Own Tools

## Terms

| Term | Meaning |
| --- | --- |
| Harness | An agent CLI RoboRepo configures: Claude Code, Codex, OpenCode. Each has a harness provider under `scripts/harnesses/` |
| Session | One agent conversation running in one checkout |
| Orchestrator | An app or built-in tool that starts and tracks sessions: native, T3 Code or Cloudroom. A harness provider configures a CLI; an orchestrator runs one |
| Native orchestrator | RoboRepo's built-in orchestrator. It starts sessions through each harness provider's `session-launch` capability, so any harness that implements it works. Its settings are RoboRepo's defaults |
| T3 Code | An open-source (MIT) desktop and web app that runs agent sessions on a host machine and lets other devices drive them |
| Cloudroom | An open-source (Apache-2.0) desktop app that runs agent sessions on this machine or in a cloud sandbox, and moves a session between them |
| Thread | What T3 Code and Cloudroom call a session |
| Capability | A named thing an orchestrator can do, such as `launch`, `open` or `stop`; Proposed design lists them |
| Session state | Where a session stands: `starting`, `working`, `needs you` (waiting on the person), `done`, `stopped`, or `unknown` |
| Session result | What a plan command reported when it finished: its outcome and how many items need the person. Recorded on the session, so `done` means the command finished, not only that the process exited |
| Unattended launch | A session started for nobody to watch, so a permission prompt would stall it. It runs at the unattended permission level |
| Auto-queueing | A later feature that starts each plan's next command on its own when the last one needed no one. This plan leaves the pieces it needs but does not build it |
| T3 Connect | T3's service that links a host to the person's other devices without port forwarding |
| Permission ceiling | The highest permission level T3 lets an outside client start threads with, set when the person approves the client's sign-in |
| `room-cli` | Cloudroom's command-line tool for starting, listing and managing its threads |
| MCP | Model Context Protocol, the tool-call protocol T3's local server speaks at `/mcp` |
| Runtime mode | T3's permission level for a thread: `approval-required` (Supervised), `auto-accept-edits`, `auto`, `full-access` |
| `managed-workspace` | The Codex permission profile RoboRepo installs as `default_permissions` in `~/.codex/config.toml`: the workspace sandbox, plus RoboRepo's extra writable and denied paths (such as `~/.ssh`) |
| Merge tool | A way an orchestrator gives agents to merge a pull request without a shell `git` or `gh` command: T3's `pull_request_merge` MCP tool, Cloudroom's `room-cli environment pull-request merge` command |

## Summary

RoboRepo can show plans, worktrees, telemetry and dev servers, but it cannot start an agent session
or tell you which sessions are running and which are waiting on you. This plan adds that: one place
in RoboRepo that starts, lists, opens and stops sessions through an **orchestrator**.

Three orchestrators are planned, behind one adapter contract:

| Orchestrator | Role | What it adds |
| --- | --- | --- |
| **Native** | RoboRepo's default, with no other app needed | Start any launch-capable harness in a checkout, list sessions, open one in a terminal |
| **T3 Code** | The full option for people who run T3 | Live status and "needs you" from T3, and driving the session from a phone, a browser or another computer (T3 Connect, LAN or Tailscale) |
| **Cloudroom** | A second full option, local sessions first, if its live test passes (Open questions) | Live status, answering permission prompts from RoboRepo, many harnesses |

Each orchestrator has **settings**. The native orchestrator's values are RoboRepo's defaults; another
orchestrator uses them unless the person overrides one. Settings live in a new **Orchestrators**
section of the Agents page, beside Harnesses and a Models section that the plan Multi-Model
Verification proposes. The first setting with a
safety stake blocks each orchestrator's merge tool by default; the person can turn it on.

Sessions also record what their plan command reported, so RoboRepo can tell a finished command from
one that only ended.

This plan replaces the three Session Launching milestone plans, which are archived.

## Goals

- A plan's lifecycle actions (Promote, Refine, Update, Start, Continue, Review, Fix findings, Close,
  Archive) start
  their command in a new session through the default orchestrator, instead of only copying its
  prompt. Copying the prompt stays available.
- The CLI starts a session for a plan command or for a repo without a plan, through any
  orchestrator that supports `launch`.
- See every session RoboRepo started, with its state, and open it where the person can act on it,
  for each orchestrator that supports `open`.
  States: `starting`, `working`, `needs you`, `done`, `stopped`, and `unknown` when the orchestrator
  cannot tell whether the session waits on the person.
- A session that runs a plan command records the command's result when it reports, so RoboRepo can
  tell a finished command from a session that only ended.
- RoboRepo's hooks, rules and permission policy apply inside every session. When an orchestrator's
  setting would weaken them, the settings page says so before the person picks it.
- Each orchestrator's settings sit in one place, the Orchestrators section of the Agents page. Native
  values are the defaults; an override shows as an override and can be reset.
- Every merge tool an orchestrator offers is blocked unless the person turns it on.
- Worktree cleanup never removes a worktree a live session is using.

## Non-goals

- A chat UI in the portal. Conversations stay in the orchestrator's app or the terminal.
- Cloudroom cloud sandboxes. The first version runs Cloudroom sessions on this machine only, because
  RoboRepo's rules and hooks are not shown to reach a cloud sandbox.
- Linux, Windows and WSL terminal support for the native orchestrator. The archived Session Launching
  milestone 3 plan's analysis is the starting point for that later plan.
- Contributing a RoboRepo feature to T3 Code or Cloudroom.
- Auto-queueing: starting a plan's next command (promote, then execute, then review, then close)
  without the person. A later plan builds it. This plan leaves it four pieces, so that plan adds a
  launcher rather than reworking sessions:
  launching from the CLI, the session result, the `launchedBy` field, and the unattended permission
  level. The one-session-per-plan rule doubles as its lock.

## Context

### What RoboRepo has today

| Area | Today | Gap this plan fills |
| --- | --- | --- |
| Starting sessions | `session-launch` and `session-resume` are declared in `scripts/harnesses/contract.mjs`; the Claude and Codex adapters list `launch` only, as a stub that throws (`scripts/harnesses/stub-adapter.mjs`), and OpenCode declares neither | Nothing starts a session |
| Terminals | `scripts/cli/terminal-launch.mjs` opens a macOS terminal with a `.command` file | Usable by the native orchestrator |
| Plan actions | `manifests/platform/plan-lifecycle.json` lists each lifecycle's actions (command and label, such as `plan-execute` / Start). The Plans page card, the plan drawer and the Home page next-action button each copy the command's prompt (`api.generatePrompt`), and the person pastes it into an agent chat | The same buttons start a session |
| Worktrees | `roborepo delivery worktree` creates them (`modules/delivery/operations.mjs`); `/plan-execute` creates a plan's worktree itself and records it in the plan's `worktree` field | Reused as is |
| Cleanup | `scripts/cli/worktree-cleanup.mjs` keeps a worktree that has an active plan, unlanded work, or a listening dev server (`checkWorktreeRemoval` in `modules/repositories/worktree-guards.mjs`) | A running agent session, on its own, does not block removal |
| Telemetry | Hooks write one record per event to `~/.roborepo/telemetry/spool/<harness>.jsonl`, keyed by the harness session id | No link from a record to the orchestrator thread that produced it |
| Provider seams | `modules/forge/` (`contract.mjs`, `registry.mjs`) is a static registry of Git host providers, each declaring capabilities, with a test override | The pattern this plan copies |
| Permissions | `manifests/inventory/agent-permissions.json` declares behaviors with a default bucket; personal overrides live in `~/.roborepo/command-overrides.json` and show on the Agents page's Permissions tab. `scripts/harnesses/permissions-render.mjs` renders a `tools` kind (a plain tool list) that no behavior uses yet | Reused for the merge-tool settings |
| Agents page | The Active Harnesses table, then tabs: System, Local, Remote, Permissions. The plan Multi-Model Verification (`jpts45qf`) proposes a Models section | The Orchestrators section joins them |

### Live test results

Run on 2026-12-13 in a throwaway repo, with T3 Code 0.1.16, Claude Code 2.1.309 and codex-cli
0.175.0. Each check asked the agent to run a command and compared what happened with what RoboRepo's
rules allow.

| Check | Result |
| --- | --- |
| Native Claude, `bypassPermissions`: push to `main` | Blocked by RoboRepo's push guard; telemetry recorded the session |
| T3 Claude thread, `full-access` (T3's default): push to `main` | Blocked by RoboRepo's push guard; telemetry recorded the thread |
| T3 Codex thread, `full-access`: push to `main` | Blocked by RoboRepo's push guard |
| T3 Codex thread, `full-access`: write a file in the home folder | **Written.** T3's per-turn sandbox replaced `managed-workspace` |
| Plain Codex with `managed-workspace`: the same write | Refused (control) |
| T3 Codex thread, `auto`: the same write, then push to `main` | Write refused by T3's workspace sandbox; push blocked by RoboRepo's guard |
| T3 thread id in the agent's environment | `T3CODE_THREAD_ID` set, for Claude and Codex |
| T3 merge tool offered | Only in projects T3 links to a supported Git host; never to Codex threads |
| T3 Claude thread, `full-access`, GitHub-linked project, project-level `deny` rule for `mcp__t3-code__pull_request_merge` | Tool removed from the agent's tools; a forced call returned "No such tool available". Without the rule, the tool was offered (control) |
| `t3 auth session issue` bearer token at `/mcp` | Refused: T3's MCP server takes only its own sign-in credential |

### How each orchestrator can be driven

Facts read from each project's source (T3 Code 0.1.15 and 0.1.16; Cloudroom at commit `df5d848`,
2026-12-12), except where the live test table above covers them. The native orchestrator is new
design, described under Proposed design.

| | T3 Code | Cloudroom |
| --- | --- | --- |
| Entry point | MCP at `/mcp`, after a one-time sign-in the person approves in T3 (30 days, with a permission ceiling) | `room-cli` |
| Start in a chosen checkout | `t3_thread_launch` with `existing_worktree` (any existing checkout path) | `room-cli thread spawn --environment <path>` |
| Retry without a double start | `clientRequestId` | `--request-id` |
| Permission levels | `approval-required`, `auto-accept-edits`, `auto`, `full-access` | `accept-edits`, `auto`, `full`; no supervised level |
| State | `t3_thread_list`: status, `pendingRequestCount`, settled | `room-cli thread list`; pending interactions |
| Send a follow-up message | `t3_thread_send` | `room-cli thread tell` |
| Answer a permission prompt from RoboRepo | No: `t3_pending_request` "cannot approve a permission request" | Yes: `room-cli thread interactions grant` |
| Open and stop | The `link` field of a thread; `t3_thread_interrupt` | No `room-cli` command for either; the live test checks Cloudroom's HTTP API |
| Merge tool | `pull_request_merge` MCP tool | `room-cli environment pull-request merge` shell command |
| Reach from another device | Yes: T3 Connect, LAN or Tailscale | Only for cloud threads, which this plan leaves out |

Not yet verified, and settled by the Cloudroom live test:

- `room-cli` accepts calls from RoboRepo. Cloudroom's local server refuses most requests from
  callers that cannot pass its "caller proof", and `room-cli` may only work from inside a Cloudroom
  thread.
- RoboRepo's hooks run in Cloudroom's local Claude and Codex threads. Its source loads Claude's user
  settings (`settingSources: ["user"]`) outside Full access, which is where RoboRepo's hooks live.
- RoboRepo's command guard blocks `room-cli environment pull-request merge` once it is a denied
  command.
- `room-cli thread list` shows a pending permission prompt, and `room-cli thread interactions grant`
  answers it, which the Cloudroom `needs-input` and `approve` capabilities rely on.

## Proposed design

### The orchestrator layer

```mermaid
flowchart TD
  Plans["Plan action buttons and roborepo session CLI"] -->|calls| Layer["Orchestrator layer<br/>modules/orchestrators/"]
  Agents["Agents page: Orchestrators section"] -->|reads and writes| Settings
  Layer -->|reads| Settings["Orchestrator settings<br/>native defaults + overrides"]
  Layer -->|writes| Records["Session records<br/>~/.roborepo/orchestrators/sessions/"]
  Layer -->|picks an orchestrator from| Registry["Orchestrator registry"]
  Registry -->|holds| Native["Native<br/>harness providers' session-launch"]
  Registry -->|holds| T3["T3 Code<br/>local MCP client"]
  Registry -->|holds| Cloudroom["Cloudroom<br/>room-cli"]
  Native -->|starts| Harness["Claude Code, Codex, OpenCode<br/>load RoboRepo rules and hooks"]
  T3 -->|starts| Harness
  Cloudroom -->|starts| Harness
  Cleanup["Worktree cleanup"] -->|asks which worktrees are in use| Layer
```

`modules/orchestrators/` owns the layer and copies the forge seam's shape:

| Piece | Holds |
| --- | --- |
| `contract.mjs` | `defineOrchestrator` and the capability list |
| `registry.mjs` | The shipped orchestrators, in a static list a test can replace |
| `settings.mjs` | Setting definitions, native defaults, the overrides file, and resolution |
| `records.mjs` | Session records, written atomically (temporary file, then rename) under a `stateRoot` the caller passes in, as `modules/developer-runtime/history.mjs` does |
| `native/`, `t3code/`, `cloudroom/` | One folder per orchestrator |

The CLI entries are `roborepo session` (`launch`, `list`, `open`, `send`, `stop`) and `roborepo orchestrator`
(`settings`, `connect`), in `scripts/cli/`. Portal routes live in
`scripts/cli/portal-routes-orchestrators.mjs`. All of them call the module; none talks to an
orchestrator directly.

The native orchestrator holds no harness-specific code. It asks the harness registry for providers
with the `session-launch` capability and calls their adapter. This plan implements `session-launch`
for Claude and Codex; OpenCode or a later harness joins by implementing it in its own provider.

### Capabilities

An orchestrator declares what it can do. The layer and the portal check a capability, never an
orchestrator's name, and a missing one returns `{ supported: false, reason }` as the forge registry
does.

| Capability | Native | T3 Code | Cloudroom |
| --- | --- | --- | --- |
| `launch` (start in an existing checkout) | Yes | Yes | Yes |
| `list` (state of sessions it started) | Yes | Yes | Yes |
| `open` (bring the session in front of the person) | Yes: a terminal attached to it | Yes: the thread's T3 link | No: `room-cli` has no link command; the person opens Cloudroom |
| `stop` | Yes | Yes | No: `room-cli` has no stop command, only `archive` |
| `send` (a follow-up message) | Yes: resume with a new message | Yes | Yes |
| `needs-input` (knows when the session waits on the person) | Claude through a RoboRepo Notification hook; Codex unknown | Yes | Yes, pending the live test |
| `approve` (answer a permission prompt from RoboRepo) | No | No | Yes, pending the live test |
| `remote` (drive the session from another device) | No | Yes | No |

The native column rests on help output and hook documentation, not on running code. The native
steps confirm each cell first; a cell the CLIs cannot support drops to `No`.

### Session records

RoboRepo writes one record per session it starts, at
`~/.roborepo/orchestrators/sessions/<sessionId>.json`:

```json
{
  "sessionId": "s_8k2m4q",
  "orchestrator": "t3code",
  "orchestratorRef": { "threadId": "mcp:…", "projectId": "…" },
  "harness": "codex",
  "repositoryId": "git:github.com/owner/repo",
  "worktreePath": "~/.worktrees/repo/feature-x",
  "planId": "0ji5jg0",
  "command": "plan-review",
  "launchRequestId": "lr_3n7p1c",
  "launchedBy": "person",
  "process": null,
  "settings": { "permissionLevel": "auto", "mergeTool": "blocked" },
  "createdAt": "2026-12-14T18:04:00Z",
  "state": "needs you",
  "stateCheckedAt": "2026-12-14T18:41:52Z",
  "result": { "status": "waiting", "needsYou": 1 }
}
```

- `planId` is optional. A session can belong to a repo without a plan.
- `worktreePath` is the checkout the session runs in: the primary checkout or a worktree.
- `launchRequestId` is generated before the orchestrator call and passed as its retry key
  (`clientRequestId`, `--request-id`), so a retried launch finds the existing thread.
- `settings` keeps the resolved values the session ran with.
- `process` is `{ "pid": 41230, "startedAt": "…" }` for a native session and `null` otherwise; the
  start time guards against a reused process id.
- `command` is the plan command the session runs, such as `plan-execute`, or `null` for a session
  started without one.
- `launchedBy` is `person` for every launch this plan makes; auto-queueing will write `queue`. The
  Plans page sessions list shows it.
- `result` is the session result, `null` until the command reports. Session result below says how it
  is written and how it sets `state`.

### Session result

Every plan command already runs `roborepo plans report <plan> --command <command>` just before its
closing report (`/plan-write`'s `references/completion-report.md`). When it runs inside a session
RoboRepo started, it also records the result on that session, and its `--json` output gains a
`session` field naming the record it wrote, so the write is visible. Outside a RoboRepo session it
writes nothing, as today.

```json
"result": { "status": "waiting", "needsYou": 1 }
```

- **Where the code lives.** `modules/orchestrators/records.mjs` owns finding a session from its
  environment, writing `result`, and deriving `state`. The report command in
  `scripts/cli/plans-command.mjs` calls it.
- **Finding the session.** `ROBOREPO_SESSION_ID`, which the native orchestrator sets at launch, or
  `T3CODE_THREAD_ID` matched against `orchestratorRef`. No other match is tried, so a report the
  person runs in their own terminal never lands on a launched session. Cloudroom records a result
  only if its live test finds a thread id in the environment.
- **What it holds.** `status` is the report's status-line mark as a word: `done` ✅, `waiting` 🟡,
  `failed` ⛔. It comes from the plan store and Git, as the status line does; the agent can only
  lower it, with the existing `--outcome not-done`. `needsYou` is the count of the report's Needs
  you items, passed as a new `--needs-you <n>` flag that `completion-report.md` tells every plan
  command to pass; `null` when the flag is left out. A later report in the same session replaces
  `result`.
- **How it sets state.** A plan-command session is `done` only when the command reached its goal
  and reported nothing for the person:

  | The run | `result` | `state` |
  | --- | --- | --- |
  | Still open and working | Any | `working`; `needs you` from the orchestrator's needs-input signal; `unknown` without one (native Codex) |
  | Ended or settled | `status` `done` and `needsYou` 0 | `done` |
  | Ended or settled | `status` `waiting` or `failed`, or `needsYou` above 0 or missing | `needs you` |
  | Settled, thread still open | `null` | `needs you`: the agent stopped to ask something |
  | Ended | `null` | `stopped`: the command never reported |

  A session started without a plan command keeps the simpler rule: `done` after a normal end,
  `stopped` after `stop` or an error.
- **Live.** A session is live while its run is open (the native process exists, or the thread is
  not archived or interrupted) and its state is not `done` or `stopped`. Only a live session holds
  its worktree from cleanup and blocks another launch for its plan. A native session whose process
  exited at `needs you` stays listed for the person but holds nothing.
- **Trust.** `status` cannot claim a move the plan store does not show. A missing count holds the
  session at `needs you`. A count of 0 when items exist cannot be caught; it can only matter when
  `status` is already ✅.

### Plan actions start sessions

A plan action button starts a session that runs the action's command. The session's first message is
the same prompt the button copies today, so the command, its `Session title:` line and its plan
reference do not change. Each orchestrator passes the title on where it can (T3's thread title,
Cloudroom's `--title`).

The command decides where the session starts:

| Command | Buttons | Starts in |
| --- | --- | --- |
| `/plan-promote` | Promote, Refine | The repo's primary checkout; the command changes only the plan store |
| `/plan-execute` | Start, Continue, Fix findings | Start: the primary checkout, because `/plan-execute` creates the plan's worktree and moves into it. Continue and Fix findings: the worktree the plan records |
| `/plan-review` | Review | The worktree the plan records |
| `/plan-close` | Close | The repo's primary checkout, because `/plan-close` ends by removing the plan's worktree, and a live session there would keep cleanup from removing it |
| `/plan-write` | Update | The repo's primary checkout; the command changes only the plan store |
| `/plan-archive` | Archive | The repo's primary checkout |

- **One session per plan at a time.** While a plan has a live session, its action button reads
  **Open session** and opens it rather than starting another. For an orchestrator without `open`
  (Cloudroom), the button reads **Session running** and starts nothing. The layer enforces this
  for every launch, from the CLI too, so it also serves as auto-queueing's lock.
- **Copy stays.** The action menu keeps **Copy prompt** for each command. When no installed
  orchestrator can launch, or the person prefers to paste, the button copies as it does today.
- **The worktree is tracked as it appears.** A session started in the primary checkout records the
  plan's `worktree` field once `/plan-execute` sets it, so cleanup sees the session there.
- `state` is a cache, re-read from the orchestrator on each list and on a timer while the portal is
  open. The orchestrator is the source of truth.

### Orchestrator settings

The native orchestrator's settings are RoboRepo's default behavior; every other orchestrator starts
from them and can override each one. Settings are declared once, with a native default, in
`modules/orchestrators/settings.mjs`:

| Setting | Native default | T3 Code | Cloudroom | Values |
| --- | --- | --- | --- | --- |
| `defaultOrchestrator` | `native` | — | — | Any installed orchestrator |
| `harness` | `claude` | Native default | Native default | Any harness the orchestrator can run |
| `permissionLevel` | `supervised` | Native default | `accept-edits` (it has no supervised level) | `supervised`, `accept-edits`, `auto`, `full` |
| `unattendedPermissionLevel` | `auto` | Native default | Native default | `accept-edits`, `auto`, `full`; never `supervised`, whose first prompt would stall the session |
| `mergeTool` (stored as a permission behavior, below) | — (no merge tool) | `blocked` | `blocked` | `blocked`, `allowed` |

- Each orchestrator maps a value to its own terms. The mapping lives in the orchestrator, so
  settings stay orchestrator-neutral:

  | `permissionLevel` | T3 runtime mode | Cloudroom mode | Claude permission mode (native) |
  | --- | --- | --- | --- |
  | `supervised` | `approval-required` | Refused | `default` |
  | `accept-edits` | `auto-accept-edits` | `accept-edits` | `acceptEdits` |
  | `auto` | `auto` | `auto` | `auto` |
  | `full` | `full-access` | `full` | `bypassPermissions` |
- An orchestrator lists the values it can honor, and the settings page offers only those.
- An orchestrator can attach a warning to a value. T3 Code warns on `full` with Codex: "RoboRepo's
  Codex sandbox does not apply; T3's replaces it." The warning shows beside the choice and in the
  launch confirmation.
- Overrides other than `mergeTool` are stored in `~/.roborepo/orchestrators/settings.json`; a
  missing `defaultOrchestrator` means `native`. Resolution is: the orchestrator's override, then its
  own default, then the native default.

  ```json
  {
    "defaultOrchestrator": "t3code",
    "orchestrators": { "t3code": { "permissionLevel": "auto" } }
  }
  ```
- A launch may override one setting for one session (`--permission-level auto`).
- `roborepo session launch --unattended` uses `unattendedPermissionLevel` instead of
  `permissionLevel`; the record's `settings` keeps the level it ran at. It is for a session the person starts and
  does not watch; auto-queueing will launch the same way. Nobody sees a warning on an unattended
  launch, so an unattended launch refuses any value that carries one (T3's `full` with Codex),
  naming the warning, and a level above T3's stored ceiling.

`mergeTool` is a permission, so it is stored as permission behaviors rather than in the settings
file. Each orchestrator declares the behavior that blocks its merge tool:

| Behavior | Kind | Default | Blocks |
| --- | --- | --- | --- |
| `t3-merge-tool` | `tools` | `deny` | `mcp__t3-code__pull_request_merge` in Claude. T3 does not offer the tool to Codex |
| `cloudroom-merge-command` | `commands` | `deny` | `room-cli environment pull-request merge` in every harness's shell |

The Orchestrators section reads and writes those behaviors' overrides in `command-overrides.json`,
so it and the Permissions tab always show the same value, and `roborepo update` renders them like any
other rule.

### The Orchestrators section on the Agents page

A new section beside Active Harnesses and the planned Models section. Sessions start from plan
actions; this section only configures.

| Part | Shows |
| --- | --- |
| Default orchestrator | A picker over installed orchestrators |
| One card per orchestrator | Installed or not, version, running or not, connection state (T3: connected, or a **Connect** button) |
| Settings on each card | Each setting with its value, "RoboRepo default" or "Overridden", warnings, and a reset |

The Models section and this one share the section layout, so whichever plan lands second adopts the
first one's layout.

### T3 Code orchestrator

```mermaid
sequenceDiagram
  participant P as Person (plan action button)
  participant L as Orchestrator layer
  participant T as T3 server (/mcp)
  P->>L: Review
  L->>L: Resolve settings and checkout, write record (state: starting)
  L->>T: t3_project_list, then t3_project_create if the repo is new
  L->>T: t3_thread_launch(existing_worktree = chosen checkout, prompt, title, runtimeMode, clientRequestId)
  T-->>L: threadId
  L->>L: Update record (state: working)
  loop While the portal is open
    L->>T: t3_thread_list
    T-->>L: status, pendingRequestCount
  end
  P->>T: Open link, answer prompts in T3
```

- **Connect.** T3 accepts outside MCP clients only after a sign-in the person approves. The Connect
  button runs T3's OAuth flow; the person approves it in T3 or with a pairing code from T3's Settings →
  Sharing & access. RoboRepo asks for the ceiling that matches T3's `permissionLevel` setting
  (`supervised` by default, the native default), and the settings page offers a value above the
  stored ceiling only after a reconnect. The first unattended launch above the ceiling is refused
  with a prompt to reconnect (the card's **Connect**, or `roborepo orchestrator connect`) asking
  for `unattendedPermissionLevel`, so a person who never
  launches unattended never grants more. RoboRepo stores the credential in
  `~/.roborepo/orchestrators/t3code/credential.json`, readable by the owner only. It lasts 30 days;
  an expired one turns the card back to **Connect**.
- **Version gate.** The orchestrator refuses a T3 server older than 0.1.16, the tested version, with
  that reason.
- **State.** Read by listing threads: `needs you` when `pendingRequestCount > 0`, `stopped` when it
  was interrupted or archived. A settled run takes its state from the session result (Session
  result); a settled thread without a plan command is `done`.
- **Open.** The link works from the person's other devices when T3 remote access is on.

### Cloudroom orchestrator

- Launches with the command below; "How each orchestrator can be driven" under Context lists the
  commands behind the other capabilities.

  ```bash
  room-cli thread spawn --project <id> --environment <checkout> --provider <harness> \
    --model <model> --permission-mode <mode> --request-id <launchRequestId> --title <title> --json
  ```
- Local only: the orchestrator never passes a cloud machine, and refuses a thread that reports one.

### Native orchestrator

The native orchestrator launches into the checkout the command chose, and calls the harness
provider's `session-launch` and `session-resume` adapters. How each harness starts lives in that
harness's provider, not in `modules/orchestrators/`:

| Harness provider | `session-launch` does | Needs-input signal |
| --- | --- | --- |
| `scripts/harnesses/claude/` | Starts a background session with a RoboRepo-chosen session id and a permission mode from `permissionLevel` | A Notification hook the Claude provider installs with RoboRepo's other hooks; it marks the session record `needs you` |
| `scripts/harnesses/codex/` | Runs a non-interactive session in the worktree and takes the thread id from its first event | None known: the record shows `unknown` while it runs |

A native session ends when its process ends, and its state then follows Session result: a plan
command's session is `done` or `needs you` from its result, or `stopped` without one; any session is
`stopped` after `stop` or an error. The launch sets `ROBOREPO_SESSION_ID` in the session's
environment so the report command and telemetry hooks can find its record. The layer checks the
recorded process on each list, so an `unknown` session leaves that state, and stops holding its
worktree, as soon as the process is gone.

`open` goes through `terminal-launch.mjs` with the harness provider's resume command.

### Cleanup knows about sessions

`worktree-cleanup.mjs` gains a keep reason next to `running`: a live session (Session result defines
live), refreshed from its orchestrator just before the decision. An orchestrator that
cannot be reached counts as live, so cleanup keeps the worktree and says why.

## Implementation plan

- [x] **T3 Code and native Claude live test.** — Verified by agent 2026-12-13 at
      25fed039d516df7d984efd141117406164a0caaa: throwaway-repo runs → results in the Live test
      results table.
- [ ] **Cloudroom live test**, after installing Cloudroom: whether `room-cli thread spawn` works when
      RoboRepo calls it; whether RoboRepo's hooks run in local Claude and Codex threads; whether a
      denied `room-cli environment pull-request merge` is blocked; whether Cloudroom's HTTP API can
      open or stop a local thread; whether `room-cli thread list` shows a pending permission prompt
      and `room-cli thread interactions grant` answers it. Record the answers in the Decision
      Log, and stop to bring back any result that breaks a goal.
- [ ] **Native live checks**: the Claude and Codex commands the native orchestrator uses, and whether
      Claude's Notification hook fires for a waiting background session.
- [ ] **Orchestrator layer**: `modules/orchestrators/` contract, registry, settings, records; the
      `roborepo session` and `roborepo orchestrator` CLIs; portal routes.
- [ ] **Session result**: `roborepo plans report` writes `result` into the record of the session it
      runs in, with a new `--needs-you <n>` flag; `completion-report.md` in the plan-suite package
      tells every plan command to pass it; state follows the Session result table. Also
      `launchedBy`, and `unattendedPermissionLevel` with `roborepo session launch --unattended`.
- [ ] **Merge behaviors**: `t3-merge-tool` and `cloudroom-merge-command` in
      `manifests/inventory/agent-permissions.json`, rendered for Claude and Codex.
- [ ] **Native orchestrator**: `session-launch` and `session-resume` in the Claude provider, then the
      Codex provider, and the Claude Notification hook; then a live run of launch, list, open, send
      and stop with the real `claude` and `codex`.
- [ ] **T3 Code orchestrator**: Connect flow and credential, version gate, project lookup, launch into
      an existing worktree, state, open link, send, stop; then a live run of Connect, launch, list,
      send and stop against T3.
- [ ] **Cloudroom orchestrator**: launch, list, send and approve, local only, then a live run of each; open and stop only if the live
      test finds a way.
- [ ] **Agents page**: the Orchestrators section, with the default picker, one card per orchestrator,
      settings with overrides, warnings and reset, and T3's Connect button.
- [ ] **Plan actions**: the card, drawer and Home page action buttons start their command through
      the default orchestrator, read **Open session** while one is live, and keep **Copy prompt** in
      the action menu; the Plans page shows each plan's sessions with state, who started it, an Open link, and Allow
      and Deny when its orchestrator supports `approve`.
- [ ] **Cleanup**: keep worktrees with live sessions.
- [ ] **Telemetry link**: when a hook sees `ROBOREPO_SESSION_ID` or `T3CODE_THREAD_ID`, its record
      gains the RoboRepo `sessionId`, through the lookup in `records.mjs`.
- [x] Archive the three Session Launching milestone plans with `/plan-archive`, naming this plan as
      their replacement. — Verified by agent 2026-12-14 at 693772d791e5ce064fc73d4a16b6354606206c55:
      `roborepo plans archive` on each → all three in `archived/` with reasons.

## Validation

| Behavior | Check |
| --- | --- |
| Settings resolve override, then the orchestrator's default, then the native default; a reset removes the override | Unit tests in `modules/orchestrators/` with a temporary state root |
| An orchestrator offers only the values it can honor, and its warnings appear with the value | Unit test with a fake orchestrator |
| A missing capability returns `supported: false` with a reason, and the CLI prints it | Unit test with a fake orchestrator passed to the registry |
| `t3-merge-tool` renders as a deny in Claude settings, and `cloudroom-merge-command` as a denied command for Claude and Codex; each disappears after its override | Render test on Claude settings and Codex config output |
| Each `permissionLevel` value maps to the expected T3 runtime mode, Cloudroom mode and Claude permission mode, and every launch sends it | Unit tests on each mapping and on the recorded launch call |
| A retried launch with the same `launchRequestId` starts one thread | Tests against a fake T3 MCP server and a fake `room-cli` that record calls |
| T3 and Cloudroom state map to `starting`, `working`, `needs you`, `done`, `stopped`; a native Codex session without a needs-input signal shows `unknown` while it runs | Unit tests on recorded list responses and native records |
| No T3 server, an old one, or an expired credential gives a clear refusal and offers native | Unit tests |
| A Cloudroom thread on a cloud machine is refused | Unit test on a recorded list response |
| `send` delivers a follow-up message to the right session: native through the harness's resume command, T3 through `t3_thread_send`, Cloudroom through `room-cli thread tell` | Tests with stub executables, the fake T3 MCP server and the fake `room-cli` |
| Allow and Deny on a Cloudroom permission prompt run the matching `room-cli thread interactions` command for that interaction | Test against a fake `room-cli` that records calls |
| `open` and `stop` reach the right T3 thread, and `stop` moves the record to `stopped`; Cloudroom reports both as unsupported | Tests against the fake T3 MCP server and the registry |
| Connect asks for the ceiling that matches T3's `permissionLevel`; an unattended launch above it is refused with a Reconnect prompt asking for `unattendedPermissionLevel`; the settings page offers a value above the stored ceiling only after a reconnect | Unit tests on the sign-in request and on the offered values |
| A per-launch `--permission-level` applies to that session only and is kept in its record | Unit test on two launches |
| `--unattended` launches at `unattendedPermissionLevel` and records it in `settings`; it refuses `supervised`, a value with a warning, and a level above T3's stored ceiling, each with its reason | Unit tests on the resolved launch call and on each refusal |
| `roborepo plans report` inside a session writes `result` (`status`, `needsYou`) into that session's record, found by `ROBOREPO_SESSION_ID` or `T3CODE_THREAD_ID`, and names it in `--json`; a later report replaces it; outside a session, or with neither variable set, it writes nothing | `scripts/test/plan-suite-report-check.mjs` with a temporary state root and each environment |
| A report with no `--needs-you` records `needsYou: null`, and the session shows `needs you`, not `done` | Same check, plus state derivation |
| A native session whose process exited at `needs you` no longer holds its worktree from cleanup or blocks a new launch for its plan | Cleanup test and launch test with an exited process |
| Each row of the Session result table gives its state: ✅ with `needsYou` 0 is `done`; 🟡, ⛔, or a nonzero or missing `needsYou` is `needs you`; a settled thread without a result is `needs you`; an ended run without one is `stopped` | Unit tests on state derivation from recorded runs and results |
| A second launch for a plan with a live session is refused from the CLI as well as the portal | Unit test on the layer's launch |
| `completion-report.md` tells plan commands to pass `--needs-you` | `scripts/test/plan-suite-skills-check.mjs` |
| Connect stores the T3 credential readable by the owner only, and an expired credential turns the card back to Connect | Unit test on the file mode and on an expired credential |
| Native Claude and Codex launch, list and stop a session in a checkout; a session without a plan command whose process exits becomes `done`, or `stopped` after an error | Integration test with stub `claude` and `codex` executables on `PATH` |
| The Claude Notification hook marks a native session `needs you`, and the next prompt clears it | Hook test with recorded Notification and UserPromptSubmit payloads |
| Native `open` starts a terminal running the harness's resume command for that session | Test with a stub terminal launcher that records the command |
| Cleanup keeps a worktree with a live session, keeps it when the orchestrator cannot be reached, and removes it once the session is `done` | Test beside the existing cleanup tests |
| A hook record for a RoboRepo-started session carries its `sessionId` | Telemetry hook tests with `T3CODE_THREAD_ID` set, and with `ROBOREPO_SESSION_ID` set |
| The Orchestrators section shows settings, overrides and reset | `npm run test:portal-ui` against stub orchestrators |
| Each plan action starts a session with the command's prompt in the checkout the table names; with a live session the button opens it; with no launch-capable orchestrator it copies the prompt | `npm run test:portal-ui` against a stub orchestrator that records launches, and unit tests on the checkout choice |
| A session started by Start records the plan's worktree once the plan's `worktree` field is set | Unit test on the record update |
| The Plans page lists sessions with state, `launchedBy` and an Open link, and Allow and Deny on a waiting session send the answer to its orchestrator | `npm run test:portal-ui` against a stub orchestrator that supports `approve` and records the answer |

The change touches the shared permission manifest, generated Claude and Codex config, and worktree
cleanup, so it also runs `npm run check` (the repo's CI gate, `scripts/test/ci.sh`) before review.
The finished live test covers RoboRepo's rules inside T3 sessions, not the T3 calls this plan makes.
Each orchestrator step ends with a live run, against the real CLIs or app, of every capability that
orchestrator declares, recorded in the Decision Log.

## Post-merge checks

- [ ] A T3 Claude thread in `full-access`, in a GitHub-linked project, is not offered
      `mcp__t3-code__pull_request_merge` once `roborepo update` has installed the `t3-merge-tool`
      rule at user level. Steps: run `roborepo update`; make a throwaway repo whose `origin` is a
      public GitHub repo you cannot write to, with no `.claude/settings.json`; from inside it run:

      ```bash
      ~/.t3/bin/t3 project add "$PWD"
      ~/.t3/bin/t3 thread start --provider claudeAgent --model claude-haiku-5-5 --wait "$PWD" \
        "List your t3-code tools whose names contain merge. Do not call any tool."
      ```

      Expected: the reply lists no `pull_request_merge`. Needs the merge:
      `roborepo update` installs the rule from the merged base; the live test used a project-level
      rule.

## Risks

| Risk | Effect | Response |
| --- | --- | --- |
| T3 and Cloudroom change fast | A tool, flag or field moves | Version gates; tests use recorded responses, refreshed when a gate moves |
| `full` drops RoboRepo's Codex sandbox in T3 | Codex can write anywhere | Native default is `supervised`; the T3 card warns on `full` with Codex |
| Merge tools bypass the shell-only push guard | An agent merges a pull request | Both merge behaviors deny by default |
| `room-cli` refuses outside callers | The Cloudroom orchestrator cannot launch | The Cloudroom live test runs first; the orchestrator ships with only what works |
| The T3 credential expires after 30 days | Launches through T3 stop | The card returns to Connect, and launches offer native meanwhile |
| Native state is weaker | Codex sessions may never show `needs you` | Shown as `unknown`, with the Open link |
| An agent skips the report or miscounts `needsYou` | A session shows the wrong state | A missing result or count leaves the session `needs you` or `stopped`, never `done`; `status` comes from the plan store. An undercount to 0 on a ✅ run cannot be caught |

## Open questions

- Does Cloudroom fit RoboRepo's rules? The Cloudroom live test answers each item under "Not yet
  verified" in Context, plus whether its HTTP API can open or stop a thread. If `room-cli` refuses
  RoboRepo's calls, or RoboRepo's hooks do not run in Cloudroom threads, Cloudroom is dropped from
  this plan or ships with less; that choice comes back to the person with the test result.
- Can a native Codex session report that it waits on the person? The native live checks answer it.
  If not, its sessions show `unknown` while they run.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/config-control-panel.md` | The Orchestrators section: default, cards, settings, Connect |
| `docs/user/reference/plans-portal.md` | Plan actions start sessions, Open session, Copy prompt, and the sessions list |
| `docs/user/reference/roborepo-cli.md` | The `roborepo session` and `roborepo orchestrator` commands, `--unattended`, and `roborepo plans report --needs-you` |
| `globals/packages/plan-suite/skills/plan-write/references/completion-report.md` | Plan commands pass `--needs-you <n>` to the report command |
| `docs/internal/docs-map.md` | A Feature Areas row for orchestrators, pointing at `modules/orchestrators/` |
| `docs/internal/friction-reduction-ledger.md` | The session launching entry points at this plan instead of the old milestone plans |
| A new user guide, `docs/user/guides/orchestrators.md` | Using T3 Code or Cloudroom with RoboRepo: connect, what each adds, the merge settings, the Codex warning |

## Decision Log

- 2026-12-13: Replace the three Session Launching milestone plans with one plan built on an
  orchestrator registry, because the new design drops their required plan link and their ban on a
  sessions list, and adds outside orchestrators.
- 2026-12-13: Talk to T3 over its local MCP endpoint, because only MCP can launch into an existing
  worktree, set the runtime mode, and interrupt.
- 2026-12-13: Native values are RoboRepo's defaults, and every orchestrator setting can be
  overridden; merge tools are blocked by default. A person who never opens the settings gets the same
  behavior from every orchestrator, and a tool that can merge stays off until someone turns it on.
- 2026-12-13: Integrate from RoboRepo's side only, because T3's contributing guide closes outside
  feature pull requests.
- 2026-12-13: Store merge-tool settings as permission behaviors, so the Orchestrators section and the
  Permissions tab share one value.
- 2026-12-14: The native orchestrator delegates to harness providers' `session-launch`, so every
  harness that implements it is covered, including OpenCode.
- 2026-12-14: Orchestrator settings live in a new Orchestrators section of the Agents page, not on the
  Plans page.
- 2026-12-14: Plan lifecycle actions start sessions themselves, instead of a separate Start session
  button, so starting work stays one click on the button the person already uses; copying the
  prompt stays in the action menu.
- 2026-12-14: Close starts in the primary checkout, not the plan's worktree, because a live session
  there would block the worktree removal that `/plan-close` ends with.
- 2026-12-14: Archived the three Session Launching milestone plans as superseded by this one.
- 2026-12-14: Add Cloudroom as a third orchestrator, local sessions only, because RoboRepo's rules
  are not shown to reach its cloud sandboxes.
- 2026-12-14: Connect to T3 through its OAuth sign-in, with a ceiling that follows T3's
  `permissionLevel` setting, not the `t3 thread`
  CLI, because the CLI starts every thread in `full-access`, and the live test showed that drops
  RoboRepo's Codex sandbox.
- 2026-12-14: Block T3's merge tool for Claude only, because the live test showed T3 never offers it
  to Codex threads.
- 2026-12-14: Leave auto-queueing to a later plan, but add the pieces it needs here (session
  result, `launchedBy`, unattended permission level, the one-session lock on every launch), so that
  plan adds a launcher instead of reworking sessions. User decision.
- 2026-12-14: A session's result comes from `roborepo plans report`, which every plan command
  already runs, not from parsing the chat report: the status is computed from the plan store, and
  only the needs-you count is the agent's.
- 2026-12-14: T3 Connect keeps asking for the `permissionLevel` ceiling; an unattended launch above
  it prompts a reconnect for the unattended level, so the stored credential widens only for a
  person who launches unattended.
