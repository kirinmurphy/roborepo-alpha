---
id: q3ie7412
next_action: Answer the open questions in this plan (the Codex approvals reviewer value first), then run /plan-promote on it.
blocked_by: []
depends_on: []
related: ["vttxofoy", "r7zlk6zh"]
reviewed_commit: 6ac7704a9f0ba37cda2854ac589f7ae69776a0c2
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
| A | Cannot work in the worktree the command creates | OpenCode | Works there, or stops and hands the folder to the user |
| B | Leaves the command during CI waits because requests are blocked | Codex | No request the command makes ends it |
| C | Approvals went to an automatic reviewer nobody chose | Codex | The installed config states the reviewer |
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
| OpenCode | Nothing found yet (Open question 3) | Not observed | Cannot ask: an ask becomes a deny |

Terms used below:

- **Worktree folder**: where RoboRepo creates a repo's worktrees, `~/.worktrees/<repo name>` unless
  the plans config names another.
- **Approvals reviewer**: Codex's `approvals_reviewer` setting. `user` sends approval requests to the
  person; `auto_review` sends eligible ones to a reviewer agent.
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

- An OpenCode session finishes a delivery without editing in the primary checkout.
- A Codex session stays on `roborepo delivery next` from first edit to green CI.
- Codex's approvals reviewer is whatever RoboRepo's installed config says, in every session.
- A Codex session spends no approval on a local check that cannot pass in its sandbox.
- One command reproduces the three-harness comparison and prints its evidence.

## Non-goals

- Changing what `roborepo delivery next` decides. Only what surrounds it changes.
- Skipping the failing-check log download inside Codex: draft pull request 218 (branch
  `delivery-next-json-log-error`) already does it. This plan starts from that change.
- Opening Azure log storage (`*.blob.core.windows.net`) to Codex shells; pull request 218 rejected it.
- Widening OpenCode's write boundary beyond worktrees of the session's own repo.

## Current state

Each cause below was checked on 2026-12-29 against `main` at `6ac7704a` and the Codex session logs
of that day. "Confirmed" means the code or log shows it; the rest is listed under Open questions.

### A. OpenCode and the new worktree

Confirmed. The refusal text comes from three files in sequence:

```mermaid
flowchart LR
  A["OpenCode asks: external_directory<br/>for the worktree folder"] --> B["evaluateOutside<br/>globals/harnesses/opencode/plugin/roborepo-plugin.mjs"]
  B --> C["decideTarget<br/>globals/system/safeguards/write-scope.mjs<br/>write outside the checkout: bucket of repo-write-boundary = ask"]
  C --> D["harnessAnswer<br/>globals/system/safeguards/answer.mjs<br/>ask becomes deny where the harness cannot ask"]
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
- The `enter-worktree` sentence already says: "Where the harness cannot move a session, tell the
  user to open that folder as a new session." The OpenCode agent did not do that. It edited in the
  primary checkout, moved the edits with `roborepo delivery move-edits`, and ran later commands
  through `env -C <worktree>`.

### B. Codex and blocked requests

Codex ends a running command when its network proxy refuses a request the command makes. Pull
request 218's description records the evidence: exit code -1, with the command's output replaced by
the block message. Blocked hosts in the day's eleven session logs:

| Host | Block reason in the log | Caller | Status |
| --- | --- | --- | --- |
| `productionresultssa6.blob.core.windows.net` | not on the allowlist | Failing-check log download | Pull request 218 skips it in Codex; open, draft |
| `cafe.github.com` | not on the allowlist | `gh` usage reports | Fixed by `5a998c7f` (`GH_TELEMETRY=false` in Codex shells) |
| `nodejs.org`, `raw.githubusercontent.com` | not on the allowlist | `scripts/cli/node-release-health.mjs`, run by `scripts/doctor.sh`. The only code in the repo that requests either host; not matched to the log events one by one | Open. `ROBOREPO_SKIP_NODE_RELEASE_CHECK=1` already skips it, and `scripts/test/pre-push-check.sh` sets it |
| `api.github.com` | "local/private network addresses are blocked" | Not identified | Open. Two events in one session; the host is on the allowlist |
| `127.0.0.1` | "local/private network addresses are blocked" | Not identified | Open. See D |

The one Codex session that began after `5a998c7f` and `286e3235` merged recorded no blocked request.
That is one session; Open question 8 asks whether the fixes were installed for it.

### C. The approvals reviewer

On 2026-12-29 most Codex sessions sent approval requests to the automatic reviewer, though nothing
RoboRepo installs asks for it: `~/.codex/config.toml` has no `approvals_reviewer` line, and
`renderCodexConfig` (`scripts/harnesses/permissions-render.mjs`) writes none; it preserves a line
the user wrote (`docs/internal/hooks-internals.md`, `docs/user/reference/codex-hooks.md`).

| Started (local) | Started by | Codex version | Reviewer |
| --- | --- | --- | --- |
| 2026-12-28, all 13 sessions | Codex Desktop, `codex exec` | not read | `user` |
| 12-29 08:46 | `codex exec` | 0.175.0 | `user` |
| 12-29 10:18 | `codex-tui`, source `vscode` | 0.180.0 | `auto_review` |
| 12-29 15:17 to 15:19, 3 sessions | `codex exec` | 0.180.0 | `auto_review` |
| 12-29 16:36 to 16:58, 5 sessions | `codex-tui`, source `vscode` or none | 0.180.0 | `auto_review` |
| 12-29 20:20 | `codex-tui`, source `cli` | 0.180.0 | `user` |

What changed between 08:46 and 10:18 is the Codex version (0.175.0 to 0.180.0) and the name the app
records for itself (`Codex Desktop` to `codex-tui`). The one session started from a terminal on the
new version still had `user`. That one session suggests the value follows where a session is started and not the
config file, but it is a single case and a changed default in 0.180.0 is not ruled out (Open
question 4). What sets the value is not found.

One cause is ruled out. The three 15:17 to 15:19 runs are reported to have passed
`codex exec --approvals-reviewer auto-review`, and Codex's help says a resumed session saves that
choice, so those runs could have changed the default. They did not: the 10:18 session had
`auto_review` five hours before the first of them.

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

1. creates a throwaway worktree with `roborepo delivery next --branch`;
2. starts one headless session there with a fixed one-line task;
3. finds that session's log with the provider's existing locator and prints, in one format: every
   shell command the agent ran with its working folder, every approval request with who answered
   it, every refusal with its reason, and every blocked network host;
4. prints which expected commands were missing or replaced: a `git commit` in place of
   `roborepo delivery commit`, any `gh` call, any `roborepo delivery ci`, and any file edit or
   `roborepo delivery move-edits` whose folder is the primary checkout.

How each harness is started and where its log lives stay provider data, read through the registry;
the command names no harness. OpenCode gains `headlessPromptArgs`. The log readers are pure
functions over a log, so their check runs on recorded fixtures without starting a session.

A smaller version, readers only, is Open question 7.

### A. OpenCode works in the repo's worktree folder

Recommended: let an OpenCode session write into a registered worktree of its own repo inside the
worktree folder. `evaluateOutside` asks `worktreeEntryDecision` before it denies, and allows the
target when that function trusts it. The plugin imports only its own files and reaches shared code
through `deps.bridgeDecision`; how it reaches `worktreeEntryDecision` is Open question 9.

This is wider than what Claude has. Claude's trust moves the session, after which writes are
bounded to the one worktree it moved into. An OpenCode session stays rooted in the primary checkout
and could write into every registered sibling worktree. If the write zone changes, the header of
`globals/system/safeguards/write-scope.mjs` and the `repo-write-boundary` description change with
it. Open question 2 holds the narrower alternatives.

Alongside, the `enter-worktree` sentence stops offering a choice the agent can get wrong. Its
fallback clause becomes an instruction to stop: tell the user the folder and end the turn, and do
not edit anywhere else.

### B. No request ends the command in Codex

Pull request 218 lands first. Then, per open host:

| Host | Action | Check |
| --- | --- | --- |
| `nodejs.org`, `raw.githubusercontent.com` | Confirm the caller, then skip the Node release check under Codex (keyed on `CODEX_THREAD_ID`, as pull request 218 does) with a printed reason | `node-release-health.mjs --check` with `CODEX_THREAD_ID` set calls no fetch |
| `api.github.com` | Reproduce the block first; no fix is chosen until its cause is known | Open question 6 |
| `127.0.0.1` | Workstream D | Workstream D |

A host is added to `agent.networkDomains` in `modules/forge/providers/github/provider.json` only
when a command cannot do its job without it. None of the open hosts meets that today.

### C. The installed Codex config states the reviewer

`renderCodexConfig` writes `approvals_reviewer` inside the generated block when the user's own
config has no such line, and still preserves a line the user wrote. The value is the user's decision
(Open question 1). Whether a config line wins over whatever set `auto_review` on 2026-12-29 is
checked first; if it does not, the plan reports that and stops this workstream for a decision.

### D. Codex and local checks

First find what reaches `127.0.0.1` (Open question 5). The cause decides the change:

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
- [ ] E: Add `roborepo dev delivery-check`, which starts the sessions and prints the readers' output.
- [ ] E: Run it once on `main` and keep the output as the baseline in this plan.
- [ ] A: Have OpenCode's `evaluateOutside` allow a target `worktreeEntryDecision` trusts.
- [ ] A: Update the `write-scope.mjs` header and the `repo-write-boundary` description to match.
- [ ] A: Reword the `enter-worktree` fallback to a stop instruction.
- [ ] B: Land pull request 218, or rebase this work on it.
- [ ] B: Compare the 20:20 session's `GH_TELEMETRY` with the installed config (Open question 8).
- [ ] B: Confirm `node-release-health.mjs` is what requested `nodejs.org` and `raw.githubusercontent.com`.
- [ ] B: Skip the Node release check under Codex.
- [ ] B: Reproduce the `api.github.com` block and record its cause.
- [ ] C: Find what sets `approvals_reviewer` to `auto_review` in sessions on Codex 0.180.0.
- [ ] C: Check that an `approvals_reviewer` line in `config.toml` decides the value in a session the
      desktop app starts; stop workstream C for a decision if it does not.
- [ ] C: Render `approvals_reviewer` in the generated block when the user has none.
- [ ] D: Identify the process that reaches `127.0.0.1` in Codex sessions.
- [ ] D: Apply the change for the cause found.
- [ ] Update the docs listed under Documentation impact.

## Validation

| Workstream | Check | Passes when |
| --- | --- | --- |
| E | New check over recorded log fixtures | Each reader lists the commands, approvals, refusals and blocked hosts in its fixture |
| A | `node scripts/test/opencode-plugin-check.mjs`, `node scripts/test/worktree-folder-check.mjs` | A write into a registered worktree of the session's repo is allowed; one into another repo's worktree, or a folder outside the worktree folder, is denied |
| A | `node scripts/test/delivery-next-check.mjs` | The `enter-worktree` sentence carries the stop instruction |
| B | `node scripts/test/node-release-health-check.mjs` | With `CODEX_THREAD_ID` set, no request is made and the reason is printed |
| C | `node scripts/test/codex-command-permission-check.mjs` | A config with no reviewer line renders the chosen value; a config with either value keeps it |
| D | The row of D's table for the cause found | As that row says |
| All | `bash scripts/doctor.sh --quiet`, `npm run check:prose` | Pass; the change touches permission rules, harness config and rule text |

## Post-merge checks

- [ ] `roborepo dev delivery-check` reports no deviation in any harness. Steps: run
      `roborepo update`, then `roborepo dev delivery-check` in the form the answer to Open question 7
      settles (with its real-delivery flag, if it gains one). Expected: each harness lists
      `roborepo delivery commit`, no `gh` call, no `roborepo delivery ci`, no blocked host, and no
      edit in the primary checkout. Needs the merge: installed hooks, the OpenCode plugin and Codex
      config are written from the merged base by `roborepo update`.
- [ ] A Codex session started from the desktop app records the chosen reviewer. Steps: start one
      session from the Codex desktop app in this repo and send it any message, then read
      `approvals_reviewer` in its log under `~/.codex/sessions/`. Expected: the value chosen in
      Open question 1. Needs the merge: the installed Codex config is rendered from the merged
      base. Needs a person: an agent cannot start a session from the desktop app, and the headless
      route did not show the same value on 2026-12-29.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/codex-hooks.md` | The reviewer is now stated by RoboRepo, not only preserved; the network list if a host is added |
| `docs/internal/hooks-internals.md` | Same reviewer sentence; OpenCode's use of the worktree-folder test |
| `docs/user/reference/roborepo-cli.md` | The `enter-worktree` row; `dev delivery-check` is development-only and gets no user reference entry |
| `docs/internal/testing.md` | The new log-reader check and when to run `dev delivery-check` |
| `local/skills/roborepo-development/SKILL.md` | Which local checks run in Codex's sandbox; the `dev delivery-check` command |
| `manifests/inventory/agent-permissions.json` (`repo-write-boundary` description) | Name OpenCode among the harnesses that enter the worktree folder |

## Risks

- **A widens a write boundary.** An OpenCode session could write into a sibling worktree another
  session is using. The allowance is limited to registered worktrees of the same repo in the
  worktree folder, but it is wider than Claude's, which covers only the one worktree a session
  moved into.
- **C may not hold.** If the app passes the reviewer per session, a config line changes nothing.
  A task in C checks this before any render change.
- **E costs real sessions and real pull requests.** Each run uses model tokens in three harnesses and
  opens draft pull requests. It is a development command run on purpose, never part of CI.
- **Pull request 218 edits `modules/delivery/next-action.mjs`**, as does the quick change. Whichever
  lands second merges the base.

## Open questions

1. **Which approvals reviewer should RoboRepo state for Codex: `user` or `auto_review`?**
   Recommended: `user`. Every session before 2026-12-29 used it, and it keeps approval with the
   person. `auto_review` means fewer stops, with requests judged by a reviewer agent.
2. **A: how far should OpenCode's write boundary open?** Three options. Recommended: the first.

   | Option | OpenCode can write to | Cost |
   | --- | --- | --- |
   | Every registered worktree of the repo in the worktree folder | Any sibling worktree | A session can write into a worktree another session uses |
   | Only the worktree `roborepo delivery next --branch` created for this session | That one worktree | The command must record which session it created the worktree for; resuming in an older worktree needs a new session |
   | Nothing new; the sentence tells it to stop | Its own checkout | Every OpenCode delivery needs the user to open a second session |
3. **Can OpenCode move a running session to another folder at all?** Not checked. If it cannot, the
   agent works in the worktree by passing it as each shell call's working directory, and file tools
   take absolute paths; A's allowance covers both.
4. **What sets `auto_review`?** Candidates, none checked: a default that changed in Codex 0.180.0 for
   sessions the desktop app starts; an app-side setting stored outside `config.toml`.
5. **What reaches `127.0.0.1` in Codex sessions?** It ended a search-only command, so it is not the
   checks themselves. Candidates, none checked: a RoboRepo hook reporting to the local portal, or
   Codex's own tooling.
6. **Why was `api.github.com` blocked as a local/private address?** Two events in one session. Not
   reproduced.
7. **E: how much should `dev delivery-check` do?** Recommended: start the sessions and deliver to
   this repo's real remote, behind an explicit flag, closing its own draft pull requests and removing
   its worktrees at the end. A local fixture remote cannot exercise CI waits, which is where two of
   the deviations happened. The smaller version is the log readers alone, run over logs the user
   points at (`roborepo dev delivery-check --log <file>`), with sessions started by hand: no launch
   data, token cost or pull request cleanup, but no one-command reproduction.
8. **Were the two Codex fixes installed for the one clean session?** If `roborepo update` had not
   run before the 20:20 session, its clean record says nothing about `5a998c7f`. This is checked before any host work in
   workstream B by comparing the session's `GH_TELEMETRY` with the installed config.
9. **A: how does OpenCode's plugin reach `worktreeEntryDecision`?** Two routes, neither tried. The bridge (`globals/system/safeguards/bridge.mjs`, the one function through which the plugin asks shared safeguard code for a decision) could answer it as part of a write decision. Or the plugin could load the module from the hook snapshot (`~/.roborepo/hook-snapshot/`, the copy of the permission manifest and the modules hooks import, written by `roborepo update`; Claude's hook already loads `worktree-folder.mjs` from it). Recommended: the bridge, so the plugin keeps a single route to shared code.
