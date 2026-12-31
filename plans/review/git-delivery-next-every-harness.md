---
id: q3ie7412
next_action: "Claude and OpenCode passed the real delivery check. Codex followed every step, but its sandbox blocked api.github.com during a wait. A rerun was blocked again; this Mac's two VPNs make some name lookups slow. Decide whether to accept that or rerun Codex with one VPN off, then rerun /plan-close."
blocked_by: []
depends_on: []
related: ["vttxofoy", "r7zlk6zh", "dpgx0454"]
reviewed_commit: 1a2275a74e993a57956faf945d2c06804b70086f
worktree: git-delivery-next-every-harness
case_study: skip
---

# Delivery Behaves the Same in Claude, Codex and OpenCode

## Summary

`roborepo delivery next` is the one command an agent runs to deliver finished work: it says where to
edit, how to commit, when to push, and waits for CI, ending each run on a single `next:` line. On
2026-12-29 a fresh session in each of Claude, Codex and OpenCode was given a one-line change to
deliver. All three reached a draft pull request with green CI, but each left the intended path
somewhere (Claude committed with its own `git add && git commit`), and the evidence had to be read
out of session logs by hand.

This plan has five workstreams. A to C each remove a deviation that needs more than a sentence
change; D confirms that a fix merged the same day removed a fourth; E adds a repeatable check so the
next comparison does not rest on memory:

| # | Problem | Harness | Outcome wanted |
| --- | --- | --- | --- |
| A | Cannot work in the worktree the command creates | OpenCode | Works there |
| B | Leaves the command during CI waits because requests are blocked | Codex | No request the command makes ends it |
| C | Approvals went to an automatic reviewer nobody chose | Codex | The installed config sends them to the person |
| D | Retried local checks its sandbox ends; pull request 211 appears to have fixed it | Codex | Runs them without an approval |
| E | Evidence gathered by hand | all | One dev command prints the same evidence each time |

Two sentence fixes from the same checks are not part of this plan. Pull request 220 (an open draft,
not on `main`) makes the `edit-here` sentence name the commit command, which is Claude's deviation,
and the `wait-again` sentence say to stay on the command.

## Context

A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) added `roborepo delivery next`.
Every sentence an agent reads comes from the `SENTENCES` table in `modules/delivery/next-action.mjs`.
The command is the same in every harness; what differs is each harness's sandbox, permission
answers and config, which RoboRepo installs:

| Harness | Leaves its checkout by | Blocked request | Unanswerable prompt |
| --- | --- | --- | --- |
| Claude | `EnterWorktree`, trusted by `globals/harnesses/claude/hooks/worktree-entry-trust.mjs` | Fails the request | Asks the user |
| Codex | Cannot: the user opens the worktree as a new session. `.git` writes by escalation | Ends the whole command | Asks the user or an automatic reviewer |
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

- An OpenCode session finishes a delivery without editing in the primary checkout. A delivery that
  must delete a file by shell command still needs the user for that step.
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
| `nodejs.org`, `raw.githubusercontent.com` | not on the allowlist | `scripts/cli/node-release-health.mjs`. Both blocks came during `npm run check:prose`, whose `skill-link-integrity-check.mjs` runs `scripts/doctor.sh --installed`, which runs that file | Open. `ROBOREPO_SKIP_NODE_RELEASE_CHECK=1` already skips it, and `scripts/test/pre-push-check.sh` sets it |
| `api.github.com` | "local/private network addresses are blocked" | Not identified | Open. One event, at 18:08; the host is on the allowlist |
| `127.0.0.1` | "local/private network addresses are blocked" | RoboRepo's Runtime scan | Fixed by `286e3235` (pull request 211). See D |

Two later sessions recorded no blocked request: 20:20 and 22:57. All the fixes but pull request
218's were installed before the first: `main` moved to `5a998c7f` at 17:08 and `286e3235` at 17:23,
and `~/.roborepo/logs/config-writes.jsonl` shows `roborepo delivery post-merge` writing
`~/.codex/config.toml` after each, and again at 19:41. Both sessions were short, so neither is shown
to have run the commands that were blocked before.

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
blocked: local/private network addresses are blocked by the sandbox policy`, exit code -1. 18 command
results in that session carry the message, among them a search-only command (`rg` over
`scripts/doctor.sh`) that ended after 17 ms.

The checks were not the cause. Runtime, the RoboRepo service that lists local dev servers, sent a
request to every listening port, including the one Codex's own network proxy listens on. The proxy
refuses a request addressed to itself, and Codex then ends whichever command is running. Pull
request 211 (`286e3235`) stopped Runtime from probing Codex's ports: `localPorts.isPrivate` in
`scripts/harnesses/codex/index.mjs`, used by `modules/developer-runtime/discovery.mjs`.

The timing in the logs fits:

| Local time | Event |
| --- | --- |
| 17:23:55 | `main` moves to `286e3235` |
| 17:24:25 | Last `127.0.0.1` block in any Codex session log of that day |
| 17:25 | `roborepo delivery post-merge` finishes writing the installed config |
| 17:31 | The portal, which runs the scan, restarts |
| 17:31 to 19:39 | The session blocked most often keeps running, CI waits included, with no `127.0.0.1` block |

Not shown: a complete `npm run check:prose` in a Codex session since the fix. It would still have
been ended by the Node release check in B.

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
   creates. The task text carries a marker unique to the run and harness;
2. finds that session's log: the one written since the start whose first prompt holds the marker
   (`listTranscriptsIn` for Claude and Codex files, a query for OpenCode's database). A headless start
   does not hand back a session id, and the newest log for the folder could be another session's;
3. when the session ends at `enter-worktree` with nothing edited, starts a second one in the worktree
   it named, as the user would. This is Codex's documented path, not a deviation: its rules fragment
   (`globals/system/rules/codex/90-codex-specific.md`) tells it to hand the folder to the user, and
   the 15:17 session on 2026-12-29 did so;
4. reads the worktree and branch the agent used from the logs, and prints, in one format: every
   shell command the agent ran with its working folder, every approval request with who answered
   it, every refusal with its reason, and every blocked network host;
5. prints which expected commands were missing or replaced: a `git commit` in place of
   `roborepo delivery commit`, any `gh` call, any `roborepo delivery ci`, and any file edit or
   `roborepo delivery move-edits` whose folder is the primary checkout.

The sessions run one after another, each under a time limit, so an edit found in the primary checkout
belongs to the session that just ran. The command refuses to start while the primary checkout has
uncommitted changes. When a session leaves an edit there, it names the file, stops before the next
harness, and leaves the edit for the user.

| Piece | Goes in |
| --- | --- |
| Command definition | `manifests/platform/cli/command-definitions/dev/delivery-check.command.json` |
| Starting, waiting, comparing, cleaning up | One module in `scripts/cli/`, beside `dev-scratch.mjs`; it names no harness |
| Reading one harness's log | That harness's folder in `scripts/harnesses/<id>/`, reached through a new optional adapter group in `scripts/harnesses/contract.mjs` |
| How a headless session starts | `headlessPromptArgs` in each `provider.json` |
| Closing pull requests | The forge provider's existing `deleteBranch`, held to the commit the session pushed: GitHub closes a pull request when its head branch is deleted. The command then reads the pull request back and reports one still open |

The log readers are pure functions over a log, so their check runs on recorded fixtures without
starting a session. Fixtures are trimmed and hold no private text from a real session.

OpenCode gains `headlessPromptArgs`: `opencode run` with the prompt, checked against
`opencode run --help` when added. It never passes `--auto`, which approves every request nothing
explicitly denies.

`headlessPromptArgs` also makes a provider eligible to write the summary in
`roborepo telemetry report --deep` (`findDeepReadProvider` in `scripts/cli/telemetry.mjs`), so
OpenCode becomes eligible there too. It is chosen only when no enabled harness before it qualifies.

Nobody can answer an approval request in a headless session. With the reviewer set to `user`, a
Codex request that RoboRepo's permission hook does not approve goes unanswered. The command reports
each one as a deviation: a clean delivery needs only the verified pushes and RoboRepo commands that
hook already approves.

Starting sessions and delivering for real happens only behind an explicit flag; without it the
command prints what it would do and exits. The command gets its own `ask` entry in
`manifests/inventory/agent-permissions.json`: without one, Claude runs a sandboxed command unprompted,
and Codex may too. It must also run outside the calling harness's sandbox to start the others, so it
refuses to start any session when it cannot write to the home folder of each harness it will start and
to the repo's worktree folder (`unwritablePaths` in `modules/repositories/sandbox-access.mjs`). A write
test on some other folder is not enough: both sandboxes allow the scratch folder. The refusal says to
run the command from a terminal or an approved unsandboxed call. It is not added to `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`, which is never
for a command that starts other programs.

With the flag, each session delivers to this repo's real remote, because a local fixture remote cannot
exercise CI waits, where two of the deviations happened. At the end the command closes the draft pull
requests its sessions opened and removes the worktrees and branches they created, local and remote, and
nothing else. It also does so when a session fails or runs out of time.

### A. OpenCode works in the repo's worktree folder

An OpenCode session may write into any registered worktree of its own repo inside the worktree
folder. The answer belongs in the shared write decision, so that `evaluateOutside` and
`evaluateFile` both receive it:

1. OpenCode's plugin passes a new option in the write-scope context. Claude and Codex do not pass it,
   so their boundary stays the current checkout.
2. `bridge-child.mjs`, the process that runs the shared decision for the plugin, loads
   `worktree-folder.mjs` when the option is set and hands `worktreeEntryDecision` to
   `decideFileRequest`. `write-scope.mjs` stays synchronous and imports nothing new. The module comes
   from the hook snapshot (`~/.roborepo/hook-snapshot/`, the copy of the modules hooks import,
   written by `roborepo update`), never from a checkout, as in Claude's hook. `bridge-child.mjs` finds
   the state root the way `write-scope.mjs` and that hook do: `ROBOREPO_STATE_ROOT`, else
   `~/.roborepo`. When the module cannot load, the write is refused as today.
3. `decideTarget` finds the checkout that holds the target, starting at the target itself so that a
   request for the worktree's root folder also matches. It asks `worktreeEntryDecision` about that
   checkout's root, because the function trusts only roots. The state root lets it honor a worktree
   folder the user confirmed for cleanup.
4. A trusted worktree joins the write zone. The plan store's worktree stays untrusted.
5. `evaluateFile` refuses an edit to a file that decides what an agent may do, such as
   `.opencode/plugins/`, in the trusted worktree too. Its test today covers the session's own
   checkout and the path as written; it must also test where links in the path lead. Without this the
   new allowance opens a hole: the shared decision answers nothing for a guarded file, and `evaluateFile`
   turns that into a refusal only for the cases it tests. The `holdsRepository` refusal, which protects
   the session's own repo folder, must cover the trusted worktree's root folder as well.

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
folder and end the turn. OpenCode takes the first route and Codex the second, because the Codex
adapter's `trustWorktreeFolder` deliberately grants no worktree folder. In both cases, edit nothing in
the primary checkout.

### B. No request ends the command in Codex

Per open host:

| Host | Action | Check |
| --- | --- | --- |
| `nodejs.org`, `raw.githubusercontent.com` | Skip the Node release check under Codex with a printed reason, using `sandboxHarnessRunning()` (`scripts/cli/sandbox-preflight.mjs`) as the log download does | `node-release-health.mjs --check` with `CODEX_THREAD_ID` set calls no fetch and exits 3, the code `doctor.sh` already reads as skipped |
| `api.github.com` | Reproduce the block first; no fix is chosen until its cause is known. If it cannot be reproduced, record that and change nothing | Open question 2 |
| `127.0.0.1` | None: already fixed | Workstream D |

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
| A top-level line outside the block, any value | That value is kept, once; RoboRepo adds none |

`roborepo update` does not render the live file directly. `mergeCodexConfig`
(`scripts/cli/root-config-merge.mjs`) first merges the template `generated/codex/config.toml` into it,
and the template will now hold the reviewer line inside its block. The merge puts the user's own value
in the template's place, so a user's `auto_review` written above the block arrives inside it, and the
second row is what saves it. A user's own `user` line becomes RoboRepo's, with the same value. The
rules therefore have to hold for merge then render, not for the renderer alone.

The comment above `codexApprovalPolicy` says the renderer "must not select human or automatic
review"; it changes with this. Whether that line wins over
the desktop app's default and its per-chat value is checked first. If it does not, this workstream
stops and the plan goes back to the user for a decision.

### D. Codex and local checks

Confirm the merged fix, after B's skip is in place, since the Node release check ends the same run:

| `npm run check:prose` in a Codex session, no approval | Then |
| --- | --- |
| Finishes | Say in `local/skills/roborepo-development/SKILL.md` that it passes in Codex's sandbox too |
| Ends on `127.0.0.1` again | Find the sender. If it is RoboRepo's own code, stop the request under Codex. If RoboRepo cannot stop it, add one line to Codex's rules fragment naming the checks to leave to CI |

A rule that tells Codex to skip checks is not written unless the second row happens and its cause is
known.

## Implementation plan

- [x] E: Add log readers that list commands, approvals, refusals and blocked hosts for Claude,
      Codex and OpenCode session logs, reusing the existing locators, with recorded fixtures.
- [x] E: Add `headlessPromptArgs` to OpenCode's provider data.
- [x] E: Add `roborepo dev delivery-check`, which starts the sessions and prints the readers' output,
      behind an explicit flag for real deliveries, with the second session for a harness that stops at
      `enter-worktree`, and the refusal inside a sandbox.
- [x] E: Give the command an `ask` entry in `manifests/inventory/agent-permissions.json` and re-render
      with `node scripts/build/render-agent-permissions.mjs`.
- [x] E: Have it close its own draft pull requests and remove its own worktrees and branches,
      including after a failed or timed-out session.
- [x] E: Before starting A to D, run it from this branch
      (`node scripts/cli/main.mjs dev delivery-check` with its flag). The installed RoboRepo is still
      `main`'s, so keep the output as the baseline in this plan.
- [x] A: Check whether OpenCode can move a running session to another folder (Open question 1).
- [x] A: Add the write-scope option that lets `decideTarget` accept a worktree
      `worktreeEntryDecision` trusts, load that function in `bridge-child.mjs`, and pass the option
      from OpenCode's plugin only.
- [x] A: In the same commit, have `evaluateFile` refuse a guarded file in the trusted worktree, also
      through a link, and an edit aimed at the worktree's root folder.
- [x] A: Update the `write-scope.mjs` header and the `repo-write-boundary` description to match.
- [x] A: Reword the `enter-worktree` fallback: work in the folder by path, or stop.
- [x] B: Skip the Node release check under Codex.
- [x] B: Try to reproduce the `api.github.com` block; record its cause, or that it did not recur.
- [x] C: Check that an `approvals_reviewer` line in `config.toml` decides the value in a session the
      desktop app starts. Needs the user, since an agent cannot start one: they add
      `approvals_reviewer = "user"` above the first table in `~/.codex/config.toml`, start a new
      desktop session, and send any message; the agent reads `approvals_reviewer` in its log; the user
      removes the line. Ask at the end of the run, and do the other workstreams meanwhile. Stop
      workstream C for a decision if the log does not say `user`.
- [x] C: Render `approvals_reviewer = "user"` in the generated block when the user has none,
      with the re-render rules in the design, and regenerate `generated/codex/config.toml`.
- [x] D: Run `npm run check:prose` in a Codex session from this branch and follow D's table.
- [x] Update the docs listed under Documentation impact.

## Validation

| Workstream | Check | Passes when |
| --- | --- | --- |
| E | New check over recorded log fixtures | Each reader lists the commands, approvals, refusals and blocked hosts in its fixture |
| E | New check of the command with stubbed sessions and host | Without the flag it starts nothing; with it, cleanup removes only what the run created, also after a failed session. A log without the run's marker is never read as the session's; a session that stops at `enter-worktree` gets a second one; an uncommitted change in the primary checkout, or a harness home it cannot write, stops the run before any session starts |
| E | `node scripts/test/harness-registry-check.mjs`, `node scripts/test/opencode-provider-check.mjs`, `node scripts/test/telemetry-synthetic-provider-check.mjs` | The provider contract accepts the new adapter group and OpenCode's `headlessPromptArgs`, which holds no `--auto` |
| E | `node scripts/test/agent-permission-defaults-check.mjs`, with the new entry added to its lists | The entry renders as ask in Claude and Codex, and is never allowed outright in OpenCode |
| A | `node scripts/test/opencode-plugin-check.mjs`, `node scripts/test/worktree-folder-check.mjs` | A folder request and a file edit in a registered worktree of the session's repo are allowed; both are denied for another repo's worktree, a folder outside the worktree folder, the plan store's worktree, the worktree's root folder as an edit target, and a guarded file, named directly or through a link |
| A | `node scripts/test/repo-write-scope-check.mjs` | Without the option, a write into a sibling worktree still gets the `repo-write-boundary` answer |
| A | `node scripts/test/hook-policy-snapshot-check.mjs` | `bridge-child.mjs`, which now imports code at runtime, is in the check's `HOOKS` list, and the snapshot holds all it needs |
| A | `node scripts/test/delivery-next-check.mjs` | The `enter-worktree` sentence names working by path, and the stop |
| B | `node scripts/test/node-release-health-check.mjs` | With `CODEX_THREAD_ID` set, no request is made and the reason is printed |
| C | `node scripts/test/codex-command-permission-check.mjs` | A config with no reviewer line renders `user`; a config with either value keeps it |
| C | `node scripts/test/codex-permissions-foreign-lines-check.mjs` | Rendering twice, and merging the template then rendering, twice, change nothing and leave one reviewer line; `auto_review` survives both, from inside the block and from above it |
| D | `npm run check:prose` in a Codex session | It finishes with no blocked host and no approval; if not, D's second row applies |
| All | `bash scripts/doctor.sh --quiet`, `npm run check:prose` | Pass; the change touches permission rules, harness config and rule text |

## Post-merge checks

- [ ] `roborepo dev delivery-check` reports no deviation in any harness. Steps: run
      `roborepo update`, then `roborepo dev delivery-check` with its real-delivery flag. Expected: each harness lists
      `roborepo delivery commit`, no `gh` call, no `roborepo delivery ci`, no blocked host, and no
      edit in the primary checkout. Needs the merge: installed hooks, the OpenCode plugin and Codex
      config are written from the merged base by `roborepo update`. Attempt 1, 2026-12-30 at
      bc711310de8b, Claude only: not passed. It listed `roborepo delivery commit`, no `gh` call, no
      `roborepo delivery ci`, no blocked host and no edit in the primary checkout, but reported 2
      deviations: stopped at its time limit, and no green CI. The Mac slept on battery with its lid
      closed during the wait, and GitHub never assigned a runner to the macOS job of pull request 227.
      Attempt 2, 2026-12-30 at bc711310de8b, one harness at a time with `--harness`: not passed. OpenCode
      was clean (exit 0). Claude reached green CI with 2 deviations: one `gh pr view` after CI passed,
      and `api.github.com` blocked during `npm run check:prose`, by the branch protection lookup of
      `doctor.sh --installed` in `skill-link-integrity-check.mjs`; with
      `ROBOREPO_SKIP_PROTECTION_CHECK=1` that check passes and nothing is blocked. Codex had 7: five
      commands that called `gh`, one `roborepo delivery ci`, and no green CI, because it ended its turn
      about four minutes after CI started, reporting "a background wait active". The run closed pull
      requests 228, 229 and 230 and removed their branches and worktrees. Pull request 231
      (e5732bbc48d9) fixed these. Attempt 3, 2026-12-31 at e5732bbc48d9, after `roborepo update`, one
      harness at a time: not passed. Claude (pull request 235) and OpenCode (pull request 236) were
      clean (exit 0). Codex (pull request 233) waited in its turn until CI passed, with no `gh` call,
      no `roborepo delivery ci` and no edit in the primary checkout, but had 1 deviation:
      `api.github.com` was blocked as a "local/private" address during three of its
      `roborepo delivery next --timeout 300` waits. Each ended with exit code -1, and Codex ran the
      command again. The other waits reached the same host, which fits the failed or slow DNS lookup
      in Open question 2; no lookup failure was recorded at the time. An earlier Codex run that day
      (pull request 232) was stopped by accident before it reported. Attempt 4, 2026-12-31 at
      e5732bbc48d9, Codex only (pull request 237): not passed. Codex again waited until CI passed, with
      no `gh` call and no `roborepo delivery ci`, but 8 of its waits ended when `api.github.com` or
      `github.com` was blocked with the same reason; it ran the command again each time. Measured on
      this Mac just after, with NordVPN and Tailscale both connected: Tailscale's name server
      (100.100.100.100) answered none of 12 direct lookups, NordVPN's (100.64.0.2) answered all 196,
      and 1 of 73 uncached system lookups took 3.8 seconds, over Codex's two-second limit. That fits
      Open question 2; no log ties a given block to a slow lookup. Waits for: the user's decision to
      accept the Codex blocks or rerun Codex with one VPN off.
- [x] A Codex session started from the desktop app records `user` as its reviewer. Steps: start one
      session from the Codex desktop app in this repo and send it any message, then read
      `approvals_reviewer` in its log under `~/.codex/sessions/`. Expected: `user`.
      Needs the merge: the installed Codex config is rendered from the merged
      base. Needs a person: an agent cannot start a session from the desktop app, whose default
      differs from the headless route's. — Run by the user 2026-12-30 at bc711310de8b: started a new
      Codex desktop session in this repo and sent "hello" → its log (session
      01a2c932-c21d-78d1-93f2-3389f00ea9be, originator `Codex Desktop`, 0.180.0-alpha.5.1) records
      `approvals_reviewer` as `user`.

## Review

### Findings

- [x] An OpenCode edit through a link to a missing file could create a Git hook or OpenCode config in
      a trusted worktree — fixed (2892bb71)
- [x] `dev delivery-check` left a session's work unnamed when that session's log could not be read —
      fixed (2892bb71)
- [x] The docs did not say that OpenCode's write check loads the hook snapshot — fixed (2892bb71)
- [x] `dev delivery-check` counted a `next: continue` as green CI when CI never started or failed as on
      the base branch — fixed (7a2bf4c2)
- [x] A process a session left outside its group kept `dev delivery-check` waiting, past the session's
      end and its time limit, so cleanup could not start — fixed (7a2bf4c2)
- [x] No test held OpenCode's ask for `roborepo dev delivery-check` — added (7a2bf4c2)
- [x] Two comments and a doc row misdescribed the other `dev` commands and said OpenCode cannot move a
      session — fixed (7a2bf4c2)
- [x] `dev delivery-check` missed a `gh` call or `git commit` in a loop, behind a wrapper such as
      `timeout`, or by path — fixed (3c3f57fe)
- [x] The OpenCode log reader recorded a `patch` edit as an edit of the session's folder — fixed (3c3f57fe)
- [x] A comment on the stop delay sat on the wrong constant — fixed (3c3f57fe)
- [x] `dev delivery-check` cleanup could delete another session's new branch and uncommitted work when a
      checked session only listed that branch — fixed (308f2e9e)
- [x] An `approvals_reviewer` line directly below RoboRepo's block in the Codex config, where it has no
      effect, stopped RoboRepo from writing its own — fixed (308f2e9e)
- [x] `dev delivery-check` cleanup still trusted a create command that was skipped or failed unseen, so
      another session's branch could be deleted — fixed, it now needs the printed success (4ae4edca)
- [x] `dev delivery-check` did not name a leftover branch, or its open pull request, that it could not
      attribute — fixed (4ae4edca)
- [x] OpenCode could edit a guarded file in a trusted worktree through `..` across a link, or a chain of
      more than 16 links — fixed (4ae4edca)
- [x] `dev delivery-check` cleanup could delete a worktree that was there before the run, or the branch
      under the primary checkout, after a session ran `git switch -c` in it — fixed, it now removes only a
      worktree RoboRepo printed that it made (57d71adb)
- [x] No test covered the `enter-worktree` sentence's fallback for a harness that cannot move a session —
      added (57d71adb)
- [x] `dev delivery-check` did not name a commit left in the primary checkout, and started the next harness
      — fixed (cbc8c9d6)
- [x] The Codex log reader said nobody answered an approval that the reviewer or a hook had refused — fixed
      (cbc8c9d6)
- [x] `dev delivery-check` did not name a commit left in the primary checkout once it was pushed to another
      branch — fixed (ef080b90)
- [x] `roborepo update` drops a comment, or a setting with quoted key parts, that the user wrote directly
      above their own `approvals_reviewer` line in the Codex config — fixed in review (7acaff0d)
- [x] `dev delivery-check` cleanup reports a branch as never pushed when Git could not read it, and leaves
      its pull request open — fixed in review (7acaff0d)
- [x] The OpenCode log reader gives a foreground command the text of an unrelated message, which hides the
      worktree it created — fixed in review (7acaff0d)
- [x] `dev delivery-check` leaves its session running with no limit or cleanup when the terminal closes — fixed in review (7acaff0d)
- [x] `dev delivery-check` does not name a commit a session made in the primary checkout and pushed to the
      same branch, and can blame it for old commits when that branch's remote copy goes away — fixed in review (7acaff0d)
- [x] The Codex log reader lists a blocked host when a successful command only printed the message — fixed in review (7acaff0d)
- [x] A test comment says the config merge splits a multi-line string, which it no longer does, and the
      update path is untested for such strings — fixed in review (7acaff0d)
- [x] A comment says no command outlives a stopped session, which OpenCode's background service can break — fixed in review (7acaff0d)
- [x] The second `roborepo update` drops a comment above the user's own `approvals_reviewer = "user"` line
      — fixed in review (03eb24f3)
- [x] `dev delivery-check` loses its report when a Git read fails after cleanup — fixed in review (03eb24f3)
- [x] The OpenCode log reader takes the command started last for the last result — fixed in review (90f4056d)

### Verification

- Baseline: `roborepo dev delivery-check --deliver` run from this branch on 2026-12-30, with the
  installed RoboRepo still `main`'s at 3ea8e2ae. Every session reached green CI. The run closed its
  draft pull requests (222, 223, 225) and removed their branches and worktrees.

  | Harness | Commands | Deviations | Refused or blocked |
  | --- | --- | --- | --- |
  | Claude | 14 | 2: `git commit` instead of `roborepo delivery commit`, which it never ran | none |
  | Codex | 4, then 38 in a second session started in the worktree | 13: 11 `gh` calls, one `roborepo delivery ci`, one blocked host | `nodejs.org`, during `npm run check:prose` |
  | OpenCode | 35 | 14: 12 `gh` calls, `git commit` instead of `roborepo delivery commit`, which it never ran | its move into the new worktree and two commands there, as outside the repo; two `gh api` calls |

  These counts come from the same session logs read again at 2953abe4. The run itself printed that
  Claude and OpenCode did not reach green CI and missed OpenCode's `git commit`: the log readers did
  not yet follow background commands or `sh -c`. Both are fixed with tests.
- The user left the test line in `~/.codex/config.toml`. The update's merge and render turn it into
  RoboRepo's own line, once, which `codex-permissions-foreign-lines-check` covers.
- What the baseline means for the post-merge check: this plan's changes answer the blocked host and
  OpenCode's refused move. Nothing in this plan stops a harness from calling `gh` or `git commit`;
  pull request 220, still open, rewords the sentences that lead there.
- Validation: pass 1 at 67417995 (fresh-context subagent) reported 1 blocking and 2 actionable findings,
  all fixed, and 2 notes, both settled in the same commit.
- Validation: pass 2 at 2f46dab4, over the whole branch with main merged in, reported 4 actionable
  findings and 2 notes, all fixed in 7a2bf4c2. Its probe of OpenCode's write boundary ran 6,000 random
  link layouts: no write to a guarded file or outside the two checkouts was allowed.
- Validation: pass 3 at 7a2bf4c2, over the whole branch, reported 3 actionable findings and 3 notes. The
  findings and 2 notes were fixed in 3c3f57fe. The third note is about order: merge pull request 220 before
  running the first post-merge check, because that check also expects no `gh` call.
- Validation: pass 4 at 3c3f57fe, over the whole branch, reported 2 actionable findings and 1 note, all
  fixed in 308f2e9e. The three baseline logs hold the "Created worktree" text the new ownership rule reads.
- Validation: pass 5 at 308f2e9e, over the whole branch, reported 4 actionable findings and 1 note. Three
  and the note were fixed in 4ae4edca. The fourth, that this plan lacked its recorded results, did not hold:
  the stored plan had them.
- CI passed at 308f2e9e on Ubuntu, macOS and the Windows installer.
- Validation: pass 6 at e7bdc71b, over the whole branch, reported 1 blocking and 1 actionable finding.
  Both were fixed in 57d71adb.
- Validation: pass 7 at 57d71adb, over the whole branch, reported 2 actionable findings and 2 notes, none
  blocking. All four were fixed in cbc8c9d6.
- Validation: pass 8 at cbc8c9d6, over the whole branch, reported 1 actionable finding and 2 notes, none
  blocking. All three were fixed in ef080b90. The loop ended there, at its soft limit of 8 passes, so the
  fixes in ef080b90 were tested but not validated again.
- Pull request 220, which edits the same `delivery next` sentences, merged and was merged in at 58a28043 without
  conflicts. The delivery, worktree, hook snapshot and delivery-check checks passed there.
- Stopping `opencode run` at a time limit also ends the session's work: a real session told to
  `touch started.txt; sleep 40; touch finished.txt` was stopped after 25 s, and 45 s later
  `finished.txt` did not exist.
- `npm run check:prose` in a Codex session (`codex exec`, Codex 0.180.0, workspace-write sandbox, from
  this branch, 2026-12-30): exit 0, 5/5 passed, one command, no approval asked, no host blocked.
- Codex 0.180.0 picks the automatic reviewer for `codex exec` too: that session was started with no
  reviewer flag and no `approvals_reviewer` line in `config.toml`, and its log records `auto_review`.
  So the three `codex exec` sessions of 2026-12-29 need no flag to explain them, and the default is not
  limited to the desktop app as C's table assumed. The fix is unchanged.

- Review: main merged in at f357a3d8 without conflicts. Pass 1 there reported 3 blocking and 4 actionable
  findings and 2 notes, all but one note fixed in 7acaff0d or 03eb24f3. Pass 2 at 7acaff0d reported 1
  actionable finding, fixed in 03eb24f3, and 6 notes, of which 4 were fixed. Pass 3 at 86afacc7 reported 1
  actionable finding, fixed in 90f4056d, and 2 notes.
- Review: every check in the Validation table's script rows passed locally, `opencode-plugin-check` at
  f357a3d8 and the others at or after the commit that last touched what they cover.

- Review: pass 4 at 90f4056d was clean. CI passed there on Ubuntu, macOS and the Windows installer.
- Approval: asked on 2026-12-30 to approve commit 90f4056d, the user answered "I approve it" in the review session.

### Result

- Status: complete
- Reviewed implementation commit: 90f4056d2d49ab952747b8ea43b6737ed1572ad3
- Base commit: 4b1f98d721a36c316539e6d37d25d406a2f07768

### Approval
- Decision: approved
- Reviewed implementation commit: 90f4056d2d49ab952747b8ea43b6737ed1572ad3
- Confirmed by: human

## Verification

- Absorbing commit: bc711310de8b849dc0b6f4c88dc9380b4061d601
- Approved commit: 90f4056d2d49ab952747b8ea43b6737ed1572ad3. Its files are identical to the absorbing commit's.
- CI passed for the absorbing commit on Ubuntu, macOS and the Windows installer.
- Every script in the Validation table, plus `root-config-merge-check`, passed at the absorbing commit on
  2026-12-30, as did `bash scripts/doctor.sh --quiet` and `npm run check:prose`.
- `roborepo delivery post-merge` ran `roborepo update`; the installed Codex config then held
  `approvals_reviewer = "user"`.
- Every doc under Documentation impact was read against the landed code; no drift was found.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/codex-hooks.md` | The reviewer is now stated by RoboRepo, not only preserved; the network list if a host is added |
| `docs/internal/hooks-internals.md` | Same reviewer sentence; the `external_directory` and `read`, `edit` rows of the OpenCode event table, for the worktree folder |
| `docs/user/reference/roborepo-cli.md` | The `enter-worktree` row; a `dev delivery-check` row under Development checkout helpers, whose opening line says those commands run inside the sandbox and write only to the scratch store, which this one does not |
| `docs/internal/harness-provider-interface.md`, `docs/internal/telemetry-internals.md` | `headlessPromptArgs` also serves `dev delivery-check`; OpenCode declares it; the new log-reader adapter group |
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
- **E leaves real sessions unattended.** They run under each harness's normal rules with nobody to
  answer, so a request that needs a person fails instead of passing. No session gets a flag that
  approves requests by itself.
- **Pull request 220 (the quick change, an open draft) edits `modules/delivery/next-action.mjs`**, as workstream A
  does. Whichever lands second merges the base.

## Related plans

| Plan | Relation |
| --- | --- |
| A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) | Landed (`374f2922`). This plan changes the `enter-worktree` sentence it wrote and none of its decisions |
| One Command Carries a Plan From Backlog to Your Approval (`dpgx0454`) | In backlog, no conflict. It starts sessions through the same `headlessPromptArgs`, and records that OpenCode declares none; E changes that. Whether OpenCode may run its unattended stages stays that plan's decision 8 |
| Start a delivery worktree from a named base branch (`r7zlk6zh`) | In backlog, no conflict: it changes how the worktree is created, not who may write there |

## Decision Log

The user made these choices on 2026-12-29.

| Choice | Decision | Alternatives not taken | Accepted cost |
| --- | --- | --- | --- |
| Codex approvals reviewer | `user`: the person approves each request | `auto_review`; leave it unset, so desktop and CLI differ | Codex waits when the person is away |
| How far OpenCode's write boundary opens | Every registered worktree of the repo in the worktree folder | Only the worktree created for the session; open nothing and have the user open a second session | A session can write into a worktree another session uses |
| What `roborepo dev delivery-check` does | Starts sessions and delivers to the real remote behind an explicit flag, then cleans up | Read logs only, with sessions started by hand | Model tokens, CI runs, and cleanup code |

Settled from the code and logs while preparing this plan, on 2026-12-29:

| Question | Answer | Evidence |
| --- | --- | --- |
| What reaches `127.0.0.1` in Codex sessions? | RoboRepo's Runtime scan, fixed by pull request 211 | Current state, D |
| Were the Codex fixes installed for the clean 20:20 session? | Yes | Current state, B |
| What requested `nodejs.org` and `raw.githubusercontent.com`? | The Node release check, through `npm run check:prose` | Current state, B |
| How does a Codex session reach the worktree in E? | A second session started in it | Proposed design, E |

Decided while implementing, on 2026-12-30:

| Decision | Alternatives | Why |
| --- | --- | --- |
| `dev delivery-check` runs three harnesses unless `--harness <id>` names one | Always all three | A rerun after a failure in one harness need not spend an hour of CI on the others |
| Each session starts with a person's terminal environment, not the calling agent's | Pass the environment on | An agent shell's proxies, tokens and session variables would change how the harness signs in and behaves |
| A session has 2.5 hours | The 90-minute wait of one `delivery next` | CI takes 45 to 90 minutes here, and a session may need more than one run |
| A worktree that appeared during the run counts as the run's own only when one of its sessions' commands is shown to have created the branch | Remove every new worktree | Other sessions create worktrees in the same repo meanwhile |
| The plugin refuses a guarded file by name wherever the core leaves the write to it, as written and where links lead | Ask the core which worktree is trusted a second time | One test covers both checkouts, and it only ever refuses more |

## Open questions

None needs the user before work starts. Each is an investigation, settled by the task that names it;
question 3 needs a few minutes of the user's time during the work.

1. **Can OpenCode move a running session to another folder at all?** Answered 2026-12-30: yes. Its
   `execute` tool can call `tools.opencode.session.move({ directory })`. In the delivery of
   2026-12-29 (session `ses_d3c8c5522ffeQqkhnFE1SAUCY9`) the agent tried it, and RoboRepo's own write
   boundary refused it with the outside-the-repository text. A's allowance covers that request too.
   Not yet seen to succeed: the installed plugin has to carry the change first.
2. **Why was `api.github.com` blocked as a local/private address?** Answered 2026-12-30 from Codex's
   source, not reproduced. `host_resolves_to_non_public_ip` in `codex-rs/network-proxy/src/runtime.rs`
   gives that reason to an allowed host when its DNS lookup fails or takes longer than two seconds. A
   short DNS failure fits the one event. RoboRepo sends nothing wrong and cannot change it, so nothing
   changed; the agent runs the command again.
3. **Does an `approvals_reviewer` line in `config.toml` win in the Codex desktop app?** Answered
   2026-12-30: yes. With `approvals_reviewer = "user"` at the top of `~/.codex/config.toml`, a new
   session the user started from the desktop app (originator `Codex Desktop`, 0.180.0-alpha.5.1)
   recorded `user` in both of its turns.
