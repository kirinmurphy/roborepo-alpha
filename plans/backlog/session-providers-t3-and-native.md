---
id: 0ji5jg0
next_action: Run the live test in the first implementation step (update T3 Code, then check hooks, the Codex sandbox and merge blocking in a throwaway repo); run /plan-promote on this plan first.
blocked_by: []
depends_on: []
related: ["plan-session-launching-milestone-1", "plan-session-launching-milestone-2", "plan-session-launching-milestone-3", "96r9wbj0"]
reviewed_commit: 25fed039d516df7d984efd141117406164a0caaa
worktree:
---
# Start and Track Agent Sessions Through T3 Code or RoboRepo's Own Tools

## Terms

| Term | Meaning |
| --- | --- |
| Harness | An agent CLI RoboRepo configures: Claude Code, Codex, OpenCode |
| Session | One agent conversation running in one checkout, started by a person or by RoboRepo |
| Session provider | The code that starts and tracks sessions for RoboRepo: T3 Code or native. A harness provider (`scripts/harnesses/`) configures a CLI; a session provider runs one |
| T3 Code | An open-source desktop and web app (`pingdotgg/t3code`) that runs Claude Code and Codex sessions, with a local server that other tools reach over MCP |
| MCP | Model Context Protocol, the tool-call protocol T3's local server speaks at `/mcp` |
| Thread | T3's name for a session |
| Native provider | The session provider built into RoboRepo, which runs the `claude` and `codex` CLIs directly; its settings are RoboRepo's defaults |
| T3 merge tool | `pull_request_merge`, a tool T3 adds to every agent so it can merge a pull request |
| `managed-workspace` | The Codex permission profile RoboRepo installs as `default_permissions` in `~/.codex/config.toml`: the workspace sandbox, plus RoboRepo's extra writable and denied paths (such as `~/.ssh`) |
| Runtime mode | T3's permission level for a thread: `approval-required` (Supervised), `auto-accept-edits`, `auto`, `full-access` |

## Summary

RoboRepo can show plans, worktrees, telemetry and dev servers, but it cannot start an agent session
or tell you which sessions are running and which are waiting on you. This plan adds a **session
layer**: one place in RoboRepo that starts, lists, opens and stops agent sessions through a
**session provider**.

Two providers ship:

| Provider | Role | What it can do |
| --- | --- | --- |
| **T3 Code** | The full option, for people who run T3 Code | Start Claude or Codex sessions in a RoboRepo worktree, list them with live status, show when one needs you, open it in T3 (desktop, browser or phone) |
| **Native** | RoboRepo's default, with no other app needed | Start a Claude or Codex session in a worktree, list the ones RoboRepo started, open or stop one in a terminal |

Each provider has **settings**. The native provider's values are RoboRepo's defaults; another
provider uses them unless the person overrides one. The first setting with a safety stake is T3's
pull request merge tool: blocked by default, and the person can turn it on.

This plan replaces the three Session Launching milestone plans, which are archived when this one is
promoted.

## Goals

- From the Plans page or the CLI, start a Claude or Codex session for a plan or a repo, in a
  worktree RoboRepo creates (`roborepo delivery worktree`), through either provider.
- See every session RoboRepo started, with its state (`working`, `needs you`, `done`, `stopped`),
  and open it where the person can act on it.
- RoboRepo's hooks, rules and permission policy apply inside every session, whichever provider ran
  it. A provider never weakens them silently.
- Each provider exposes its settings in one place. Native values are the defaults; an override is
  visible as an override and can be reset.
- T3's merge tool is blocked unless the person turns it on.
- Worktree cleanup never removes a worktree a live session is using.

## Non-goals

- A chat UI in the portal. Conversations stay in T3, the terminal, or the harness's own app.
- Answering permission prompts from RoboRepo. T3 does not let outside clients approve them, and
  the native provider leaves them in the terminal. RoboRepo links to where the prompt is.
- Linux, Windows and WSL terminal support for the native provider. The provider contract keeps them
  possible; the old milestone-3 plan's analysis is the starting point for that later plan.
- Contributing a RoboRepo provider or feature to T3.
- Automatic hand-offs between plan stages (write, then execute, then review). A later plan can build
  them on this layer.

## Context

### What RoboRepo has today

| Area | Today | Gap this plan fills |
| --- | --- | --- |
| Starting sessions | `session-launch` and `session-resume` are declared in `scripts/harnesses/contract.mjs`; the Claude and Codex adapters list `launch` only, as a stub that throws (`scripts/harnesses/stub-adapter.mjs`), and neither offers `resume` | Nothing starts a session |
| Terminals | `scripts/cli/terminal-launch.mjs` opens a macOS terminal with a `.command` file | Usable by the native provider |
| Worktrees | `roborepo delivery worktree` creates them (`modules/delivery/operations.mjs`) | Reused as is |
| Cleanup | `scripts/cli/worktree-cleanup.mjs` keeps a worktree that has an active plan, unlanded work, or a listening dev server (`checkWorktreeRemoval` in `modules/repositories/worktree-guards.mjs`) | A running agent session, on its own, does not block removal |
| Telemetry | Hooks write one record per event to `~/.roborepo/telemetry/spool/<harness>.jsonl`, keyed by the harness session id | No link from a session to the plan or the provider that started it |
| Provider seams | `modules/forge/` (`contract.mjs`, `registry.mjs`) is a static registry of Git host providers, each declaring capabilities, with a test override | The pattern this plan copies |
| Permissions | `manifests/inventory/agent-permissions.json` declares behaviors with a default bucket (allow, ask, deny); personal overrides live in `~/.roborepo/command-overrides.json` and show on the Config page | Reused for the merge-tool setting |
| Push and merge guard | `globals/system/safeguards/push-guard.mjs` checks shell commands only | A merge through an MCP tool is not checked |

### What T3 Code offers

Facts from T3 Code 0.1.15, the stable release of 2026-12-08, read from its source:

- Its local server owns sessions, git and worktrees, and serves MCP at `/mcp`. The `t3` CLI issues
  short-lived full-access credentials from the running server's state file, so a local client needs
  no sign-in flow.
- `t3_thread_launch` starts a thread with a provider, model, runtime mode, and a workspace: a new
  worktree, the project root, or an **existing worktree** (`existing_worktree` with `worktreePath`,
  which must be one of the project's git worktrees). It takes a `clientRequestId`, so a retried
  launch does not start a second thread.
- `t3_thread_list` and `t3_thread_read` report status, run state, branch, worktree path and
  pending-request count. They do not report the harness's own session id.
- Milestone events (`thread.run_settled`, `thread.needs_input`) can be polled or streamed, but
  only the latest 1,000 are kept in memory, so listing threads is the reliable way to read state.
- `t3_pending_request` answers questions but cannot approve a permission request.
- New threads default to `full-access`. For Claude, full access is `bypassPermissions`; for Codex,
  T3 sends a sandbox and approval policy on every turn.
- T3 gives agents its own tools, including `pull_request_merge`, named `mcp__t3-code__<tool>` in
  Claude.
- T3's worktree cleanup removes only worktrees inside its own folder (`~/.t3/worktrees` or its
  `worktreesDirectory` setting), so it leaves RoboRepo's worktrees alone.

Unverified, and settled by the live test:

- Claude sessions started by T3 load user settings, so RoboRepo's hooks run. T3 does not pass
  `settingSources`, and the Claude Agent SDK loads every source when it is omitted.
- T3's per-turn Codex sandbox policy overrides RoboRepo's `managed-workspace` permission profile.
- A Claude permission `deny` rule stops `mcp__t3-code__pull_request_merge` under every runtime mode,
  including `full-access`; and Codex has a working equivalent.
- T3 sets `T3CODE_THREAD_ID` in Claude's environment, which would let RoboRepo's hooks tie a
  telemetry record to a thread.

## Proposed design

### The session layer

```mermaid
flowchart TD
  Plans["Plans page and roborepo session CLI"] -->|calls| Layer["Session layer<br/>modules/sessions/"]
  Layer -->|reads| Settings["Provider settings<br/>native defaults + overrides"]
  Layer -->|writes| Records["Session records<br/>~/.roborepo/sessions/"]
  Layer -->|picks a provider from| Registry["Session provider registry"]
  Registry -->|holds| T3["T3 Code provider<br/>local MCP client"]
  Registry -->|holds| Native["Native provider<br/>claude / codex CLIs + terminal"]
  T3 -->|starts through T3| Harness["Claude Code or Codex<br/>loads RoboRepo rules and hooks"]
  Native -->|starts directly| Harness
  Cleanup["Worktree cleanup"] -->|asks which worktrees are in use| Layer
```

One module, `modules/sessions/`, owns the layer. It copies the forge seam's shape:

| Piece | Holds |
| --- | --- |
| `contract.mjs` | `defineSessionProvider` and the capability list |
| `registry.mjs` | The shipped providers, in a static list a test can replace |
| `settings.mjs` | Setting definitions, native defaults, the overrides file, and resolution |
| `records.mjs` | Session records, written atomically (temporary file, then rename) under a `stateRoot` the caller passes in, as `modules/developer-runtime/history.mjs` does |
| `providers/native/`, `providers/t3code/` | One folder per provider |

The CLI entry is `roborepo session` in `scripts/cli/`, and the portal routes live in
`scripts/cli/portal-routes-sessions.mjs`. Both call the module; neither talks to a provider directly.

### Capabilities

A provider declares what it can do, and the layer and the portal check a capability, never a
provider name. A missing capability returns `{ supported: false, reason }`, as the forge registry
does.

| Capability | Native | T3 Code |
| --- | --- | --- |
| `launch` (start in an existing worktree) | Yes | Yes |
| `list` (state of sessions it started) | Yes | Yes |
| `open` (bring the session in front of the person) | Yes: a terminal attached to it | Yes: a T3 link |
| `stop` | Yes | Yes (`t3_thread_interrupt`) |
| `send` (a follow-up message) | Codex only (`codex queue`) | Yes |
| `needs-input` (knows when the session waits on the person) | No: shows `unknown` | Yes |

The native column is unverified. It rests on the help output of Claude Code 2.1.309 and codex-cli
0.175.0, which list `claude --bg`, `--session-id`, `claude agents --json`, `claude attach`,
`codex exec --json -C`, `codex resume` and `codex queue`. No RoboRepo code uses them yet. The live test
confirms each one before the native steps start, and a row the CLIs cannot support drops to `No`.

### Session records

RoboRepo writes one record per session it starts, at `~/.roborepo/sessions/<sessionId>.json`:

```json
{
  "sessionId": "s_8k2m4q",
  "provider": "t3code",
  "providerRef": { "threadId": "thr_…", "projectId": "prj_…" },
  "harness": "claude",
  "repositoryId": "git:github.com/owner/repo",
  "worktreePath": "~/.worktrees/repo/feature-x",
  "planId": "0ji5jg0",
  "launchRequestId": "lr_3n7p1c",
  "createdAt": "2026-12-13T18:04:00Z",
  "state": "working",
  "stateCheckedAt": "2026-12-13T18:06:10Z"
}
```

- `planId` is optional. A session can belong to a repo without a plan.
- `launchRequestId` is generated before the provider call and passed as T3's `clientRequestId`, so
  a retried launch finds the existing thread.
- `state` is a cache. The layer re-reads it from the provider on each list and on a timer while the
  portal is open; the provider is the source of truth.

### Provider settings

The native provider's settings are RoboRepo's default behavior, and every other provider starts from
them and can override each one. Settings are declared once, with a native default, in
`modules/sessions/settings.mjs`:

| Setting | Native default | T3 Code default | Values |
| --- | --- | --- | --- |
| `permissionLevel` | `supervised` (the harness's normal mode: RoboRepo's allow, ask and deny rules decide, and anything else prompts) | Native default | `supervised`, `accept-edits`, `auto`, `full` |
| `harness` | `claude` | Native default | Any harness with the `launch` capability |
| `mergeTool` | Not applicable: native sessions have no merge tool | `blocked` | `blocked`, `allowed` |

- A provider maps each value to its own terms: `supervised` is T3's `approval-required` and
  Claude's `default` permission mode; `full` is T3's `full-access`. The mapping lives in the
  provider, so the settings stay provider-neutral.
- A provider may declare its own setting (such as `mergeTool`), with its own default.
- A provider may refuse a value it cannot honor; the settings page shows only allowed values.
- Overrides are stored in `~/.roborepo/sessions/settings.json` as `{ "providers": { "t3code": {
  "permissionLevel": "auto" } } }`. Resolution is: provider override, then the provider's own
  default, then the native default.
- A launch may override one setting for one session (`--permission-level auto`). The record keeps
  the resolved values so the person can see what a session ran with.

`mergeTool` is a permission, so its storage is the permission manifest, not the settings file. A new
behavior, `t3-merge-tool`, uses the `tools` kind (a plain tool list; `scripts/harnesses/permissions-render.mjs`
renders it, though no behavior in the manifest uses it yet), the default bucket `deny`, and the tools
`mcp__t3-code__pull_request_merge` (plus the Codex equivalent the live test finds). The settings
page reads and writes that behavior's override in `command-overrides.json`, so the Config page and
the session settings show the same value, and `roborepo update` renders it into each harness like
any other rule.

### T3 Code provider

```mermaid
sequenceDiagram
  participant P as Person (Plans page)
  participant L as Session layer
  participant W as roborepo delivery worktree
  participant T as T3 server (/mcp)
  P->>L: Start session for plan
  L->>L: Resolve settings, write record (state: starting)
  L->>W: Create worktree
  L->>T: t3_project_list / t3_project_create for the repo
  L->>T: t3_thread_launch(existing_worktree, runtimeMode, clientRequestId)
  T-->>L: threadId
  L->>L: Update record (state: working, providerRef)
  loop While the portal is open
    L->>T: t3_thread_list
    T-->>L: status, pendingRequestCount
  end
  P->>T: Open link, answer prompt in T3
```

- **Connection.** The provider reads the running T3 server's state file the way the `t3` CLI does
  and gets a short-lived credential. When no T3 server is running, the provider reports
  `{ supported: false, reason: "T3 Code is not running" }` and the portal offers native instead.
- **Version gate.** The provider records the T3 version it was tested against and refuses a server
  older than 0.1.15 with that reason.
- **State.** Read by listing threads: `needs you` when `pendingRequestCount > 0`, `done` when the
  run has settled, `stopped` when the thread was interrupted or archived. The portal already polls,
  so the provider does not subscribe to T3's events.
- **Open.** A link into T3 for the thread. Permission prompts are answered there.

### Native provider

- Launches only into a worktree RoboRepo created.
- Claude: starts a background session with a RoboRepo-chosen `--session-id`, `--permission-mode`
  from `permissionLevel`, and the prompt. State comes from `claude agents --json`.
- Codex: runs `codex exec --json` with `-C <worktree>`, records the thread id from its first event,
  and reads state from whether the process is alive and how its last event ended. `send` uses
  `codex queue`.
- `open` attaches in a terminal (`claude attach`, `codex resume`). `needs-input` is not supported:
  the record shows `unknown`.

### Cleanup knows about sessions

`worktree-cleanup.mjs` gains a second keep reason next to `running`: a session record in a state
other than `done` or `stopped`, refreshed from its provider just before the decision. A provider
that cannot be reached counts as live, so cleanup keeps the worktree and says why.

## Implementation plan

- [ ] **Live test** in a throwaway repo, after updating T3 Code to 0.1.15 or later and installing
      the `t3` CLI (older desktop builds, such as the 0.0.x alphas, ship without it). Record each answer in this plan's Decision Log:
  - [ ] A Claude thread started by T3 runs RoboRepo's hooks (a PreToolUse hook writes a telemetry
        record; the push guard refuses `git push origin main`).
  - [ ] Whether `T3CODE_THREAD_ID` reaches Claude's hook environment.
  - [ ] A Codex thread in each runtime mode: which sandbox applies, and whether RoboRepo's Codex
        hooks run.
  - [ ] A Claude `deny` rule for `mcp__t3-code__pull_request_merge` stops the tool in
        `full-access`; find and test the Codex equivalent.
  - [ ] `t3_thread_launch` with `existing_worktree` on a worktree made by
        `roborepo delivery worktree`.
  - [ ] Each native CLI command in the Capabilities section starts, lists, attaches to, stops, or
        messages a session as described.
  - [ ] If a check fails in a way that breaks a goal, stop and bring the finding back before the
        next step.
- [ ] **Session layer**: `modules/sessions/` contract, registry, settings, records; the
      `roborepo session` CLI (`launch`, `list`, `open`, `stop`, `settings`); portal routes.
- [ ] **Merge-tool behavior**: `t3-merge-tool` in `manifests/inventory/agent-permissions.json`,
      rendered for Claude and Codex, shown on the Config page and the session settings.
- [ ] **T3 Code provider**: connection, version gate, project lookup, launch into an existing
      worktree, list and state mapping, open link, stop.
- [ ] **Native provider, Claude**: launch, list, open, stop.
- [ ] **Native provider, Codex**: launch, list, open, stop, send.
- [ ] **Plans page**: a Start session action on a plan, a Sessions list with state and an Open
      link, and provider settings with overrides marked and a reset.
- [ ] **Cleanup**: keep worktrees with live sessions.
- [ ] **Telemetry link**: when a hook sees a session RoboRepo started (by `T3CODE_THREAD_ID` or the
      native session id), its record gains the RoboRepo `sessionId`. Skip this step if the live
      test shows no usable id.
- [ ] Archive the three Session Launching milestone plans with `/plan-archive`, naming this plan as
      their replacement.

## Validation

| Behavior | Check |
| --- | --- |
| Settings resolve override, then provider default, then native default; a reset removes the override | Unit tests in `modules/sessions/` with a temporary state root |
| A provider without a capability returns `supported: false` with a reason, and the CLI prints it | Unit test with a fake provider passed to the registry |
| The merge tool renders as `deny` by default and as allowed after the override | Render test on Claude settings and Codex config output |
| A retried T3 launch with the same `launchRequestId` creates one thread | Test against a fake MCP server that records calls |
| T3 state maps to `working`, `needs you`, `done`, `stopped` | Unit tests on recorded `t3_thread_list` responses |
| No T3 server, or one older than 0.1.15, gives a clear refusal and the native option | Unit test with no state file and with an old version |
| Native Claude and Codex launch, list and stop a session in a worktree | Integration test with stub `claude` and `codex` executables on `PATH` |
| Cleanup keeps a worktree with a live session, keeps it when the provider cannot be reached, and removes it once the session is `done` | Test beside the existing cleanup tests |
| Each `permissionLevel` value maps to the expected T3 runtime mode and Claude permission mode, and every launch sends it | Unit test on each provider's mapping and on the recorded launch call |
| A hook record for a RoboRepo-started session carries its `sessionId` | Telemetry hook test with `T3CODE_THREAD_ID` set, if that step ships |
| Start session works from the Plans page and the session shows in the list | Browser check with `roborepo browser` against a stub provider |

Real T3 and harness behavior is covered by the live test, recorded in the Decision Log.

The change touches the shared permission manifest, generated Claude and Codex config, and worktree
cleanup, so beyond the tests above it runs `npm run check` (the repo's CI gate, `scripts/test/ci.sh`)
before review, and `npm run test:portal-ui` for the Plans page changes.

## Risks

| Risk | Effect | Response |
| --- | --- | --- |
| T3 is pre-1.0 and changes fast | A tool or field the provider uses moves | Version gate; the provider's tests use recorded responses, refreshed when the gate moves |
| T3 defaults threads to full access | A thread skips prompts the person expects | The provider always sends `runtimeMode` from settings; native default is `supervised` |
| T3 tools bypass the shell-only push guard | An agent merges a pull request | `t3-merge-tool` deny by default; the live test confirms it holds under full access |
| T3's Codex sandbox replaces RoboRepo's profile | Codex sessions get a different boundary than RoboRepo sets | The live test measures it; the provider maps `permissionLevel` to the closest T3 mode and the settings page says what each mode means for Codex |
| Native state is weaker | The list cannot show `needs you` for native sessions | Shown as `unknown`, with the Open link |

## Open questions

- Should the Plans page offer T3 first when its server is running, or always default to native and
  let the person pick T3 in settings? Recommendation: default to native, with a `defaultProvider`
  setting, so nothing changes for someone who has not chosen T3. Either answer adds a row to the
  settings table and a matching check to the Plans page step before `/plan-promote` finishes.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/plans-portal.md` | The Start session action, the Sessions list, and provider settings |
| `docs/user/reference/roborepo-cli.md` | The `roborepo session` commands |
| `docs/user/reference/config-control-panel.md` | The `t3-merge-tool` permission |
| `docs/internal/docs-map.md` | A Feature Areas row for session providers, pointing at `modules/sessions/` |
| `docs/internal/friction-reduction-ledger.md` | The session launching entry points at this plan instead of the old milestone plans |
| A new user guide, `docs/user/guides/sessions.md` | Using T3 Code with RoboRepo: install, what the provider does, the merge-tool setting |

## Decision Log

- 2026-12-13: Replace the three Session Launching milestone plans with one plan built on a session
  provider registry, because the new design drops their required plan link and their ban on a
  Sessions list, and adds T3 Code.
- 2026-12-13: Talk to T3 over its local MCP endpoint, not the `t3 thread` CLI, because only MCP can
  launch into an existing worktree, set the runtime mode, and interrupt.
- 2026-12-13: Native provider values are RoboRepo's defaults, and every provider setting can be
  overridden; the T3 merge tool is blocked by default. A person who never opens the settings gets
  the same behavior from either provider, and a tool that can merge stays off until someone turns it on.
- 2026-12-13: Integrate from RoboRepo's side only, not by contributing to T3, because T3's
  contributing guide closes outside feature pull requests.
- 2026-12-13: Store the merge-tool setting as a permission behavior, so the Config page and the
  session settings share one value.
