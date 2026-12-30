---
id: q3ie7412
next_action: Run /plan-promote on this plan to prepare it for development; every choice that needed a person is recorded in its Decision Log.
blocked_by: []
depends_on: []
related: ["vttxofoy", "r7zlk6zh"]
reviewed_commit: 1a2275a74e993a57956faf945d2c06804b70086f
worktree:
---

# Delivery Behaves the Same in Claude, Codex and OpenCode

## Summary

`roborepo delivery next` is the one command an agent runs to deliver finished work: it says where to
edit, how to commit, when to push, and waits for CI, ending each run on a single `next:` line. On
2026-12-29 a fresh session in each of Claude, Codex and OpenCode was given a one-line change to
deliver. All three reached a draft pull request with green CI, but each left the intended path
somewhere (Claude committed with its own `git add && git commit`), and the evidence had to be read
out of session logs by hand.

This plan has five workstreams. A to D each remove a deviation that needs more than a sentence
change; E adds a repeatable check so the next comparison does not rest on memory:

| # | Problem | Harness | Outcome wanted |
| --- | --- | --- | --- |
| A | Cannot work in the worktree the command creates | OpenCode | Works there |
| B | Leaves the command during CI waits because requests are blocked | Codex | No request the command makes ends it |
| C | Approvals went to an automatic reviewer nobody chose | Codex | The installed config sends them to the person |
| D | Retried local checks its sandbox ends | Codex | Runs them, or knows to leave them to CI |
| E | Evidence gathered by hand | all | One dev command prints the same evidence each time |

Two sentence fixes from the same checks are delivered separately as a quick change and are not part
of this plan: the `edit-here` sentence now names the commit command, which is Claude's deviation,
and the `wait-again` sentence says to stay on the command.

## Context

A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) added `roborepo delivery next`.
Every sentence an agent reads comes from the `SENTENCES` table in `modules/delivery/next-action.mjs`.
The command is the same in every harness; what differs is each harness's sandbox, permission
answers and config, which RoboRepo installs:

| Harness | Leaves its checkout by | Blocked request | Unanswerable prompt |
| --- | --- | --- | --- |
| Claude | `EnterWorktree`, trusted by `globals/harnesses/claude/hooks/worktree-entry-trust.mjs` | Fails the request | Asks the user |
| Codex | Starting in the folder; `.git` writes by escalation | Ends the whole command | Asks the user or an automatic reviewer |
| OpenCode | Nothing found yet (Open question 1) | Not observed | Cannot ask: an ask becomes a deny |

Terms used below:

- **Worktree folder**: where RoboRepo creates a repo's worktrees, `~/.worktrees/<repo name>` unless
  the plans config names another.
- **Approvals reviewer**: Codex's `approvals_reviewer` setting. `user` sends approval requests to the
  person; `auto_review` sends eligible ones to a second AI that judges them in the person's place.
- **Session log**: the per-session record each harness writes; Codex's are under
  `~/.codex/sessions/<year>/<month>/<day>/`.
- **Repository family**: a checkout, its primary checkout, and every worktree Git has registered
  for that primary. A **registered worktree** is one `git worktree list` shows.
- **Bucket**: the answer a permission behavior is set to in
  `manifests/inventory/agent-permissions.json`: `allow`, `ask` or `deny`.
- **Generated block**: the part of `~/.codex/config.toml` RoboRepo writes, between
  `# BEGIN GENERATED AGENT PERMISSIONS` and its end marker. Lines outside it are the user's.
- **Rules fragment**: a file under `globals/system/rules/` (`shared/`, `capabilities/<capability>/`,
  or `<harness>/`); the fragments are rendered into the rule text each harness loads in every session.

## Goals

- An OpenCode session finishes a delivery without editing in the primary checkout, except one that
  must delete a file by shell command.
- A Codex session stays on `roborepo delivery next` from first edit to green CI.
- Codex sends approval requests to the person in every session, unless the user's own config says
  otherwise.
- A Codex session spends no approval on a local check that cannot pass in its sandbox.
- One command reproduces the three-harness comparison and prints its evidence.

## Non-goals

- Changing what `roborepo delivery next` decides. Only what surrounds it changes.
- Skipping the failing-check log download inside Codex: pull request 218 (merged as `1a2275a7`)
  already does it.
- Opening Azure log storage (`*.blob.core.windows.net`) to Codex shells; pull request 218 rejected it.
- Widening OpenCode's write boundary beyond worktrees of the session's own repo.

## Current state

Each cause below was checked on 2026-12-29 against `main` at `1a2275a7` and the Codex session logs
of that day. "Confirmed" means the code or log shows it; the rest is listed under Open questions.

### A. OpenCode and the new worktree

Confirmed. The refusal text comes from three files in sequence:

```mermaid
flowchart LR
  A["OpenCode asks: external_directory<br/>for a folder in the new worktree"] -->|sent to| B["evaluateOutside<br/>globals/harnesses/opencode/plugin/roborepo-plugin.mjs"]
  B -->|asks for a write decision| C["decideTarget<br/>globals/system/safeguards/write-scope.mjs<br/>write outside the checkout: bucket of repo-write-boundary = ask"]
  C -->|answers ask| D["harnessAnswer<br/>globals/system/safeguards/answer.mjs<br/>ask becomes deny where the harness cannot ask"]
```

- `decideTarget` bounds writes to the session's own checkout (`[root]`); only reads span the
  repository family. A sibling worktree is therefore outside for writes, by design: the file's
  header says writing across checkouts is how one session clobbers another's work.
- `repo-write-boundary` is `ask` in `manifests/inventory/agent-permissions.json`. Its description
  already promises that worktrees in the worktree folder "are entered without a prompt in harnesses
  that support it".
- Claude keeps that promise for moving a session: `worktree-entry-trust.mjs` lets `EnterWorktree`
  through when `worktreeEntryDecision` (`modules/repositories/worktree-folder.mjs`) says the target
  is a registered worktree of this repo in its worktree folder. Once moved, the worktree is the
  session's checkout and its writes are inside the boundary. OpenCode's plugin never calls
  `worktreeEntryDecision`.
- File edits meet the same refusal by a second route: the plugin's `evaluateFile` asks the same
  `decideTarget`. Allowing the folder in `evaluateOutside` alone would still leave edits refused.
- `worktreeEntryDecision` trusts only the worktree's root folder, not a path inside it.
- The `enter-worktree` sentence already says: "Where the harness cannot move a session, tell the
  user to open that folder as a new session." The OpenCode agent did not do that. It edited in the
  primary checkout, moved the edits with `roborepo delivery move-edits`, and ran later commands
  through `env -C <worktree>`.

### B. Codex and blocked requests

Codex ends a running command when its network proxy refuses a request the command makes. Pull
request 218's description records the evidence: exit code -1, with the command's output replaced by
the block message. Blocked hosts in the eleven session logs written by 20:20 that day:

| Host | Block reason in the log | Caller | Status |
| --- | --- | --- | --- |
| `productionresultssa6.blob.core.windows.net` | not on the allowlist | Failing-check log download | Fixed by `1a2275a7` (pull request 218), which skips it in Codex |
| `cafe.github.com` | not on the allowlist | `gh` usage reports | Fixed by `5a998c7f` (`GH_TELEMETRY=false` in Codex shells) |
| `nodejs.org`, `raw.githubusercontent.com` | not on the allowlist | `scripts/cli/node-release-health.mjs`, run by `scripts/doctor.sh`. The only code in the repo that requests either host; not matched to the log events one by one | Open. `ROBOREPO_SKIP_NODE_RELEASE_CHECK=1` already skips it, and `scripts/test/pre-push-check.sh` sets it |
| `api.github.com` | "local/private network addresses are blocked" | Not identified | Open. Two events in one session; the host is on the allowlist |
| `127.0.0.1` | "local/private network addresses are blocked" | Not identified | Open. See D |

Two later sessions recorded no blocked request: 20:20, after `5a998c7f` and `286e3235` merged, and
22:57, after `config.toml` was rewritten at 22:30. Neither is shown to have run the commands that
were blocked before. Open question 4 asks whether the fixes were
installed for the first.

### C. The approvals reviewer

On 2026-12-29 most Codex sessions sent approval requests to the automatic reviewer, though nothing
RoboRepo installs asks for it: `~/.codex/config.toml` has no `approvals_reviewer` line, and
`renderCodexConfig` (`scripts/harnesses/permissions-render.mjs`) writes none; it preserves a line
the user wrote (`docs/internal/hooks-internals.md`, `docs/user/reference/codex-hooks.md`).

OpenAI's documentation gives the cause: with no setting or workspace policy, the Codex desktop app
defaults to `auto_review` and the CLI defaults to `user`
([auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review),
[config reference](https://learn.chatgpt.com/docs/config-file/config-reference), read 2026-12-29).
The session logs fit that, with one group explained by a flag:

| Started (local) | Started by | Codex version | Reviewer | Fits the documented default |
| --- | --- | --- | --- | --- |
| 2026-12-28, all sessions | Codex Desktop, `codex exec` | 0.180.0-alpha.5.1, 0.175.0 | `user` | No for the desktop sessions: they ran a pre-release build |
| 12-29 08:46 | `codex exec` | 0.175.0 | `user` | Yes |
| 12-29 10:18 | `codex-tui`, source `vscode` | 0.180.0 | `auto_review` | Yes, if `vscode` marks the desktop app |
| 12-29 15:17 to 15:19, 3 sessions | `codex exec` | 0.180.0 | `auto_review` | Set by a flag: these runs are reported to have passed `--approvals-reviewer auto-review` |
| 12-29 16:36 to 16:58, 5 sessions | `codex-tui`, source `vscode` or none | 0.180.0 | `auto_review` | Yes, if they came from the desktop app |
| 12-29 20:20 | `codex-tui`, source `cli` | 0.180.0 | `user` | Yes |
| 12-29 22:57 | `codex-tui`, source `vscode` | 0.180.0 | `auto_review` | Yes, if `vscode` marks the desktop app |

The documentation does not date the desktop default, so when it began is not confirmed. Two facts
bear on the fix:

- The desktop app also keeps a reviewer per chat, in its own state file
  (`~/.codex/.codex-global-state.json`, `approvalsReviewer`). The documentation does not say whether
  that value or `config.toml` wins.
- The same documentation says what the automatic reviewer does: it judges requests to leave the
  sandbox; an action does not run when the review fails or times out; and it can make mistakes,
  "especially when a task involves untrusted content". Delivery work reads such content: pull
  request comments and CI logs.

### D. Local checks Codex's sandbox ends

A Codex session repeatedly asked for approval to retry `npm run check:prose` and
`scripts/test/skill-link-integrity-check.mjs`. Each run ended with `Network access to "127.0.0.1" was
blocked: local/private network addresses are blocked by the sandbox policy`, exit code -1;
`check:prose` ended after its second check printed, while `skill-link-integrity-check.mjs` ran. The
message appears 38 times in that session.

The checks themselves are not shown to be the cause. In the same session a search-only command (`rg`
over `scripts/doctor.sh`) ended with the same message after 17 ms, so something reaches `127.0.0.1`
during ordinary commands. It is not identified; RoboRepo's portal default is
`http://127.0.0.1:4317` (`scripts/cli/initialize.mjs`), which is a candidate and no more.

`local/skills/roborepo-development/SKILL.md` says `npm run check:prose` "passes in Claude's sandbox
… and has an allow rule in every harness". It says nothing about Codex's sandbox.

### E. How the evidence was gathered

By reading session logs and recalling what each agent did. What exists today:

| Piece | Where | Covers |
| --- | --- | --- |
| Count of approval prompts | `scripts/dev/count-permission-prompts.mjs` | Claude transcripts only |
| Finding a session's log | `locateTranscriptIn` (`scripts/harnesses/transcript-locate.mjs`), used by `scripts/harnesses/claude/index.mjs` and `scripts/harnesses/codex/index.mjs`; `scripts/harnesses/opencode/transcripts.mjs` | Claude and Codex files, OpenCode's database; read for telemetry totals |
| Starting a headless session | `headlessPromptArgs` in `globals/harnesses/<id>/provider.json` | Claude and Codex; OpenCode has none |

Nothing lists the commands an agent ran, its approval requests, refusals or blocked hosts, and
nothing starts the three sessions on one task.

## Proposed design

Workstream E comes first: it is how A to D are shown to work.

### E. `roborepo dev delivery-check`

A development-checkout-only command (the `dev` namespace, gated by `requireDevelopmentCheckout()`)
that, for each enabled harness whose provider declares `headlessPromptArgs`:

1. starts one headless session in the primary checkout with a fixed one-line task, as the
   2026-12-29 checks did, so the agent itself has to reach the worktree `roborepo delivery next`
   creates;
2. finds that session's log: the newest one the harness wrote for this folder since the start
   (`listTranscriptsIn` for Claude and Codex files, a query for OpenCode's database), because a
   headless start does not hand back a session id;
3. reads the worktree and branch the agent used from that log, and prints, in one format: every
   shell command the agent ran with its working folder, every approval request with who answered
   it, every refusal with its reason, and every blocked network host;
4. prints which expected commands were missing or replaced: a `git commit` in place of
   `roborepo delivery commit`, any `gh` call, any `roborepo delivery ci`, and any file edit or
   `roborepo delivery move-edits` whose folder is the primary checkout.

How each harness is started and where its log lives stay provider data, read through the registry;
the command names no harness. OpenCode gains `headlessPromptArgs`. The log readers are pure
functions over a log, so their check runs on recorded fixtures without starting a session.

`headlessPromptArgs` also makes a provider eligible to write the summary in
`roborepo telemetry report --deep` (`findDeepReadProvider` in `scripts/cli/telemetry.mjs`), so
OpenCode becomes eligible there too. It is chosen only when no enabled harness before it qualifies.

Nobody can answer an approval request in a headless session. With the reviewer set to `user`, a
Codex request that RoboRepo's permission hook does not approve goes unanswered. The command reports
each one as a deviation: a clean delivery needs only the verified pushes and RoboRepo commands that
hook already approves.

Starting sessions and delivering for real happens only behind an explicit flag; without it the
command prints what it would do and exits. With it, each session delivers to this repo's real
remote, because a local fixture remote cannot exercise CI waits, where two of the deviations
happened. At the end the command closes the draft pull requests it opened and removes the worktrees
and branches it created, and nothing else. It also does so when a session fails or runs out of time.

### A. OpenCode works in the repo's worktree folder

An OpenCode session may write into any registered worktree of its own repo inside the worktree
folder. The answer belongs in the shared write decision, so that `evaluateOutside` and
`evaluateFile` both receive it:

1. OpenCode's plugin passes a new option in the write-scope context, with RoboRepo's state root.
   Claude and Codex do not pass the option, so their boundary stays the current checkout.
2. `bridge-child.mjs`, the process that runs the shared decision for the plugin, loads
   `worktree-folder.mjs` when the option is set and hands `worktreeEntryDecision` to
   `decideFileRequest`. `write-scope.mjs` stays synchronous and imports nothing new. The module comes
   from the hook snapshot (`~/.roborepo/hook-snapshot/`, the copy of the modules hooks import,
   written by `roborepo update`), as in Claude's hook. When it cannot load, the write is refused as
   today.
3. `decideTarget` finds the checkout that holds the target, starting at the target itself so that a
   request for the worktree's root folder also matches. It asks `worktreeEntryDecision` about that
   checkout's root, because the function trusts only roots. The state root lets it honor a worktree
   folder the user confirmed for cleanup.
4. A trusted worktree joins the write zone. The plan store's worktree stays untrusted.
5. `evaluateFile` refuses an edit to a file that decides what an agent may do, such as
   `.opencode/plugins/`, in the trusted worktree too. Its test today covers the session's own
   checkout and the path as written; it must also test where links in the path lead.

Step 5 covers file tools only. Once the folder is allowed, a shell command can write any file in
that worktree, as it already can in the session's own checkout.

This is wider than what Claude has. Claude's trust moves the session, after which writes are
bounded to the one worktree it moved into. An OpenCode session stays rooted in the primary checkout
and can write into every registered sibling worktree. The header of
`globals/system/safeguards/write-scope.mjs` and the `repo-write-boundary` description change to say
so. Shell deletes do not widen: `deletableFolders` in the plugin keeps `rm` and `git rm` to the
session's own checkout and temporary folders, so a delivery that must delete a file by shell command
still needs the user.

Alongside, the `enter-worktree` sentence says what to do in a harness that cannot move a session:
work in the named folder by its path when writes there are allowed; otherwise tell the user the
folder and end the turn. In both cases, edit nothing in the primary checkout.

### B. No request ends the command in Codex

Per open host:

| Host | Action | Check |
| --- | --- | --- |
| `nodejs.org`, `raw.githubusercontent.com` | Confirm the caller, then skip the Node release check under Codex with a printed reason, using `sandboxHarnessRunning()` (`scripts/cli/sandbox-preflight.mjs`) as the log download does | `node-release-health.mjs --check` with `CODEX_THREAD_ID` set calls no fetch |
| `api.github.com` | Reproduce the block first; no fix is chosen until its cause is known | Open question 3 |
| `127.0.0.1` | Workstream D | Workstream D |

A host is added to `agent.networkDomains` in `modules/forge/providers/github/provider.json` only
when a command cannot do its job without it. None of the open hosts meets that today.

### C. The installed Codex config states the reviewer

`renderCodexConfig` writes `approvals_reviewer = "user"` inside the generated block when the user's
own config has no such line, and still preserves a line the user wrote. Every
`roborepo update` rewrites that block, and `foreignBlockContent` moves any line in it that RoboRepo
does not own above the block, as another tool's. The new line therefore needs these rules:

| Found on re-render | Result |
| --- | --- |
| The block holds `user`, no line outside it | The block holds one `user` line |
| The block holds another value, written there by another tool or the user | That line moves above the block; RoboRepo writes none |
| A line outside the block, any value | That line stays; RoboRepo writes none |

The comment above `codexApprovalPolicy` says the renderer "must not select human or automatic
review"; it changes with this. Whether that line wins over
the desktop app's default and its per-chat value is checked first. If it does not, this workstream
stops and the plan goes back to the user for a decision.

### D. Codex and local checks

First find what reaches `127.0.0.1` (Open question 2). The cause decides the change:

| Cause found | Change | Check |
| --- | --- | --- |
| RoboRepo's own code (a hook, the CLI, a check) | Do not make the request under Codex | The check for that code, with `CODEX_THREAD_ID` set, makes no request; `npm run check:prose` then passes in a Codex session |
| Something RoboRepo cannot stop | One line in Codex's rules fragment naming the checks to leave to CI | `node scripts/test/agent-workflow-rules-check.mjs` and `bash scripts/build/render-rules.sh --check` pass with the line present |

The second row is the fallback. A rule that tells Codex to skip checks is not written while the
cause is unknown.

## Implementation plan

- [ ] E: Add log readers that list commands, approvals, refusals and blocked hosts for Claude,
      Codex and OpenCode session logs, reusing the existing locators, with recorded fixtures.
- [ ] E: Add `headlessPromptArgs` to OpenCode's provider data.
- [ ] E: Add `roborepo dev delivery-check`, which starts the sessions and prints the readers' output,
      behind an explicit flag for real deliveries.
- [ ] E: Have it close its own draft pull requests and remove its own worktrees and branches,
      including after a failed or timed-out session.
- [ ] E: Run it once on `main` and keep the output as the baseline in this plan.
- [ ] A: Check whether OpenCode can move a running session to another folder (Open question 1).
- [ ] A: Add the write-scope option that lets `decideTarget` accept a worktree
      `worktreeEntryDecision` trusts, load that function in `bridge-child.mjs`, and pass the option
      from OpenCode's plugin only.
- [ ] A: Have `evaluateFile` refuse a guarded file in the trusted worktree, also through a link.
- [ ] A: Update the `write-scope.mjs` header and the `repo-write-boundary` description to match.
- [ ] A: Reword the `enter-worktree` fallback: work in the folder by path, or stop.
- [ ] B: Compare the 20:20 session's `GH_TELEMETRY` with the installed config (Open question 4).
- [ ] B: Confirm `node-release-health.mjs` is what requested `nodejs.org` and `raw.githubusercontent.com`.
- [ ] B: Skip the Node release check under Codex.
- [ ] B: Reproduce the `api.github.com` block and record its cause.
- [ ] C: Check that an `approvals_reviewer` line in `config.toml` decides the value in a session the
      desktop app starts; stop workstream C for a decision if it does not.
- [ ] C: Render `approvals_reviewer = "user"` in the generated block when the user has none,
      with the re-render rules in the design.
- [ ] D: Identify the process that reaches `127.0.0.1` in Codex sessions.
- [ ] D: Apply the change for the cause found.
- [ ] Update the docs listed under Documentation impact.

## Validation

| Workstream | Check | Passes when |
| --- | --- | --- |
| E | New check over recorded log fixtures | Each reader lists the commands, approvals, refusals and blocked hosts in its fixture |
| E | New check of the command with stubbed sessions and host | Without the flag it starts nothing; with it, cleanup removes only what the run created, also after a failed session |
| A | `node scripts/test/opencode-plugin-check.mjs`, `node scripts/test/worktree-folder-check.mjs` | A folder request and a file edit in a registered worktree of the session's repo are allowed; both are denied for another repo's worktree, a folder outside the worktree folder, the plan store's worktree, and a guarded file, named directly or through a link |
| A | `node scripts/test/repo-write-scope-check.mjs` | Without the option, a write into a sibling worktree still gets the `repo-write-boundary` answer |
| A | `node scripts/test/hook-policy-snapshot-check.mjs` | The safeguards folder's import from the hook snapshot is declared, and the snapshot holds all it needs |
| A | `node scripts/test/delivery-next-check.mjs` | The `enter-worktree` sentence names working by path, and the stop |
| B | `node scripts/test/node-release-health-check.mjs` | With `CODEX_THREAD_ID` set, no request is made and the reason is printed |
| C | `node scripts/test/codex-command-permission-check.mjs` | A config with no reviewer line renders `user`; a config with either value keeps it |
| C | `node scripts/test/codex-permissions-foreign-lines-check.mjs` | Rendering twice changes nothing and leaves one reviewer line; another value inside the block survives |
| D | The row of D's table for the cause found | As that row says |
| All | `bash scripts/doctor.sh --quiet`, `npm run check:prose` | Pass; the change touches permission rules, harness config and rule text |

## Post-merge checks

- [ ] `roborepo dev delivery-check` reports no deviation in any harness. Steps: run
      `roborepo update`, then `roborepo dev delivery-check` with its real-delivery flag. Expected: each harness lists
      `roborepo delivery commit`, no `gh` call, no `roborepo delivery ci`, no blocked host, and no
      edit in the primary checkout. Needs the merge: installed hooks, the OpenCode plugin and Codex
      config are written from the merged base by `roborepo update`.
- [ ] A Codex session started from the desktop app records `user` as its reviewer. Steps: start one
      session from the Codex desktop app in this repo and send it any message, then read
      `approvals_reviewer` in its log under `~/.codex/sessions/`. Expected: `user`.
      Needs the merge: the installed Codex config is rendered from the merged
      base. Needs a person: an agent cannot start a session from the desktop app, whose default
      differs from the headless route's.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/codex-hooks.md` | The reviewer is now stated by RoboRepo, not only preserved; the network list if a host is added |
| `docs/internal/hooks-internals.md` | Same reviewer sentence; OpenCode's use of the worktree-folder test |
| `docs/user/reference/roborepo-cli.md` | The `enter-worktree` row; a `dev delivery-check` row under Development checkout helpers |
| `docs/internal/harness-provider-interface.md`, `docs/internal/telemetry-internals.md` | `headlessPromptArgs` also serves `dev delivery-check`; OpenCode declares it |
| `docs/internal/testing.md` | The new log-reader check and when to run `dev delivery-check` |
| `local/skills/roborepo-development/SKILL.md` | Which local checks run in Codex's sandbox; the `dev delivery-check` command |
| `manifests/inventory/agent-permissions.json` (`repo-write-boundary` description) | Name OpenCode among the harnesses that enter the worktree folder |

## Risks

- **A widens a write boundary.** An OpenCode session could write into a sibling worktree another
  session is using. The allowance is limited to registered worktrees of the same repo in the
  worktree folder, but it is wider than Claude's, which covers only the one worktree a session
  moved into.
- **C may not hold.** If the desktop app's per-chat value wins, a config line changes nothing there.
  A task in C checks this before any render change.
- **C makes Codex wait.** With `user`, an unattended Codex delivery stops at each request to leave
  the sandbox until the user answers. The user accepted this.
- **E costs real sessions and real pull requests.** Each run uses model tokens in three harnesses and
  opens draft pull requests. It is a development command run on purpose, never part of CI.
- **Pull request 220 (the quick change) edits `modules/delivery/next-action.mjs`**, as workstream A
  does. Whichever lands second merges the base.

## Decision Log

The user made these choices on 2026-12-29.

| Choice | Decision | Alternatives not taken | Accepted cost |
| --- | --- | --- | --- |
| Codex approvals reviewer | `user`: the person approves each request | `auto_review`; leave it unset, so desktop and CLI differ | Codex waits when the person is away |
| How far OpenCode's write boundary opens | Every registered worktree of the repo in the worktree folder | Only the worktree created for the session; open nothing and have the user open a second session | A session can write into a worktree another session uses |
| What `roborepo dev delivery-check` does | Starts sessions and delivers to the real remote behind an explicit flag, then cleans up | Read logs only, with sessions started by hand | Model tokens, CI runs, and cleanup code |

## Open questions

None needs the user before work starts. Each is an investigation, settled by the task that names it.

1. **Can OpenCode move a running session to another folder at all?** Not checked. If it cannot, the
   agent works in the worktree by passing it as each shell call's working directory, and file tools
   take absolute paths; A's allowance covers both.
2. **What reaches `127.0.0.1` in Codex sessions?** It ended a search-only command, so it is not the
   checks themselves. Candidates, none checked: a RoboRepo hook reporting to the local portal, or
   Codex's own tooling.
3. **Why was `api.github.com` blocked as a local/private address?** Two events in one session. Not
   reproduced.
4. **Were the two Codex fixes installed for the clean 20:20 session?** If `roborepo update` had not
   run before the 20:20 session, its clean record says nothing about `5a998c7f`. The installed
   `config.toml` has the `GH_TELEMETRY` line now, but it was last written at 22:30, after that
   session, so it does not show what was installed at 20:20. The task in B settles it before any host
   work.
