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
somewhere, and the evidence had to be read out of session logs by hand.

This plan removes the four deviations that need more than a sentence change, and adds a repeatable
check so the next comparison does not rest on memory:

| # | Deviation | Harness | Outcome wanted |
| --- | --- | --- | --- |
| A | Cannot work in the worktree the command creates | OpenCode | Works there, or stops and hands the folder to the user |
| B | Leaves the command during CI waits because requests are blocked | Codex | No request the command makes ends it |
| C | Approvals went to an automatic reviewer nobody chose | Codex | The installed config states the reviewer |
| D | Retried local checks its sandbox ends | Codex | Runs them, or knows to leave them to CI |
| E | Evidence gathered by hand | all | One dev command prints the same evidence each time |

Two sentence fixes from the same checks (the `edit-here` sentence names the commit command; the
`wait-again` sentence says to stay on the command) are delivered separately as a quick change and
are not part of this plan.

## Context

A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) added `roborepo delivery next`.
Every sentence an agent reads comes from the `SENTENCES` table in `modules/delivery/next-action.mjs`.
The command is the same in every harness; what differs is each harness's sandbox, permission
answers and config, which RoboRepo installs:

| Harness | Leaves its checkout by | Blocked request | Unanswerable prompt |
| --- | --- | --- | --- |
| Claude | `EnterWorktree`, trusted by `globals/harnesses/claude/hooks/worktree-entry-trust.mjs` | Fails the request | Asks the user |
| Codex | Starting in the folder; `.git` writes by escalation | Ends the whole command | Asks the user or an automatic reviewer |
| OpenCode | Nothing found yet (see Open questions) | Not observed | Cannot ask: an ask becomes a deny |

Terms used below:

- **Worktree folder**: where RoboRepo creates a repo's worktrees, `~/.worktrees/<repo name>` unless
  the plans config names another.
- **Approvals reviewer**: Codex's `approvals_reviewer` setting. `user` sends approval requests to the
  person; `auto_review` sends eligible ones to a reviewer agent.
- **Session log**: the per-session record each harness writes; Codex's are under
  `~/.codex/sessions/<year>/<month>/<day>/`.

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
- Claude keeps that promise with `worktree-entry-trust.mjs`. OpenCode has no counterpart.
- The `enter-worktree` sentence already says: "Where the harness cannot move a session, tell the
  user to open that folder as a new session." The OpenCode agent did not do that. It edited in the
  primary checkout, moved the edits with `roborepo delivery move-edits`, and ran later commands
  through `env -C <worktree>`.

### B. Codex and blocked requests

Codex ends a running command when its network proxy refuses a request the command makes (recorded in
the note behind pull request 218: exit code -1, output replaced by the block message). Blocked hosts
in the day's eleven session logs:

| Host | Block reason in the log | Status |
| --- | --- | --- |
| `productionresultssa6.blob.core.windows.net` | not on the allowlist | Pull request 218 skips the download in Codex; open, draft |
| `cafe.github.com` | not on the allowlist | Fixed by `5a998c7f` (`GH_TELEMETRY=false` in Codex shells) |
| `nodejs.org` | not on the allowlist | Open. `scripts/doctor.sh` runs `scripts/cli/node-release-health.mjs --check` |
| `raw.githubusercontent.com` | not on the allowlist | Open. Caller not identified |
| `api.github.com` | "local/private network addresses are blocked" | Open. Two events in one session; the host is on the allowlist |
| `127.0.0.1` | "local/private network addresses are blocked" | Open. See D |

The one Codex session that began after `5a998c7f` and `286e3235` merged recorded no blocked request.
That is one session, and it is not known whether `roborepo update` had installed the fixes for it.

### C. The approvals reviewer

Confirmed: `~/.codex/config.toml` has no `approvals_reviewer` line, and `renderCodexConfig`
(`scripts/harnesses/permissions-render.mjs`) writes none; it preserves a line the user wrote
(`docs/internal/hooks-internals.md`, `docs/user/reference/codex-hooks.md`).

Refuted: the suspicion that headless runs with `codex exec --approvals-reviewer auto-review` changed
the default. The first `auto_review` session of the day started five hours before the first such
headless run:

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
new version still had `user`. So the value follows where the session was started, not the config
file. Its source is not found.

### D. Local checks Codex's sandbox ends

Confirmed: `npm run check:prose` ended in Codex with `Network access to "127.0.0.1" was blocked:
local/private network addresses are blocked by the sandbox policy`, exit code -1, after its second
check printed and while `scripts/test/skill-link-integrity-check.mjs` ran. The message appears 38
times in that session.

Not as assumed: the block is not specific to the prose checks. In the same session a search-only
command (`rg` over `scripts/doctor.sh`) ended with the same message after 17 ms. Something reaches
`127.0.0.1` during ordinary commands. It is not identified; RoboRepo's portal default is
`http://127.0.0.1:4317` (`scripts/cli/initialize.mjs`), which is a candidate and no more.

`local/skills/roborepo-development/SKILL.md` says `npm run check:prose` "passes in Claude's sandbox
… and has an allow rule in every harness". It says nothing about Codex's sandbox.

### E. How the evidence was gathered

By reading session logs and recalling what each agent did. `scripts/dev/count-permission-prompts.mjs`
already counts approval prompts in Claude transcripts; nothing reads Codex or OpenCode logs, and
nothing starts the sessions.

## Proposed design

Workstream E comes first: it is how A to D are shown to work.

### E. `roborepo dev delivery-check`

A development-checkout-only command (the `dev` namespace, gated by `requireDevelopmentCheckout()`)
that, for each enabled harness with a headless mode:

1. creates a throwaway worktree with `roborepo delivery next --branch`;
2. starts one headless session there with a fixed one-line task;
3. reads that harness's own session log and prints, in one format: every shell command the agent
   ran, every approval request with who answered it, every refusal with its reason, and every
   blocked network host;
4. prints which expected commands were missing or replaced (a `git commit` in place of
   `roborepo delivery commit`, any `gh` call, any `roborepo delivery ci`).

How each harness is started and where its log lives are provider data, read through the registry;
the command names no harness. The log readers are pure functions over a log file, so the checks run
on recorded fixtures without starting a session.

### A. OpenCode works in the repo's worktree folder

Recommended: give OpenCode the same trust Claude has. In `evaluateOutside`, before the deny, allow a
write target that is a registered worktree of the session's repo inside its worktree folder. The
test for "a worktree of this repo in its worktree folder" already exists for Claude's hook; it moves
to a shared module both call, so the two cannot drift.

Alongside, the `enter-worktree` sentence stops offering a choice the agent can get wrong. Its
fallback clause becomes an instruction to stop: tell the user the folder and end the turn, and do
not edit anywhere else.

The alternative, changing only the sentence, is in Open questions.

### B. No request ends the command in Codex

- Land pull request 218 first.
- For each open host in the table, find the caller, then choose per host: do not make the request
  under Codex (the pull request 218 pattern, keyed on `CODEX_THREAD_ID`), or add the host to
  `agent.networkDomains` in `modules/forge/providers/github/provider.json`. A host is allowed only
  when the command cannot do its job without it.
- `api.github.com` and `127.0.0.1` carry a different block reason and are investigated before any
  fix is chosen.

### C. The installed Codex config states the reviewer

`renderCodexConfig` writes `approvals_reviewer` inside the generated block when the user's own
config has no such line, and still preserves a line the user wrote. The value is the user's decision
(Open questions). Whether a config line wins over whatever set `auto_review` on 2026-12-29 is
checked first; if it does not, the plan reports that and stops this workstream for a decision.

### D. Codex and local checks

First find what reaches `127.0.0.1`. Then one of:

- the caller is RoboRepo's (a hook, the CLI, a check): stop the request under Codex, and the checks
  run;
- the caller cannot be stopped: the Codex rules fragment gains one line naming the checks to leave
  to CI, and the pre-push check skips them under Codex with a printed reason.

The second is the fallback. A rule that tells Codex to skip checks is not written while the cause is
unknown.

## Implementation plan

- [ ] E: Add `roborepo dev delivery-check` with per-provider launch and log-location data.
- [ ] E: Add log readers for Claude, Codex and OpenCode session logs, with recorded fixtures.
- [ ] E: Run it once on `main` and keep the output as the baseline in this plan.
- [ ] A: Move the worktree-folder test to a module shared by Claude's hook and OpenCode's plugin.
- [ ] A: Allow OpenCode writes into a registered worktree of the session's repo in its worktree folder.
- [ ] A: Reword the `enter-worktree` fallback to a stop instruction.
- [ ] B: Land pull request 218, or rebase this work on it.
- [ ] B: Identify the callers of `nodejs.org`, `raw.githubusercontent.com`, and the `api.github.com` block.
- [ ] B: Per host, skip the request under Codex or add the host, with a test.
- [ ] C: Find what sets `approvals_reviewer` to `auto_review` in sessions on Codex 0.180.0.
- [ ] C: Render `approvals_reviewer` in the generated Codex block when the user has none.
- [ ] D: Identify the process that reaches `127.0.0.1` in Codex sessions.
- [ ] D: Stop that request under Codex, or add the Codex rule line and the pre-push skip.
- [ ] Update the docs listed under Documentation impact.

## Validation

| Workstream | Check | Passes when |
| --- | --- | --- |
| E | New check over recorded log fixtures | Each reader lists the commands, approvals, refusals and blocked hosts in its fixture |
| A | `scripts/test/` check for the OpenCode plugin | A write into a registered worktree of the session's repo is allowed; one into another repo's worktree, or a folder outside the worktree folder, is denied |
| A | `node scripts/test/delivery-next-check.mjs` | The `enter-worktree` sentence carries the stop instruction |
| B | `node scripts/test/delivery-next-check.mjs`, `node scripts/test/delivery-ci-check.mjs` | With `CODEX_THREAD_ID` set, the host readers for each skipped request are never called |
| C | `node scripts/test/codex-command-permission-check.mjs` | A config with no reviewer line renders the chosen value; a config with either value keeps it |
| D | Depends on the cause | The request is not made under Codex, or the rule line and skip are present |
| All | `bash scripts/doctor.sh --quiet`, `npm run check:prose` | Pass; the change touches permission rules, harness config and rule text |

## Post-merge checks

- [ ] `roborepo dev delivery-check` reports no deviation in any harness. Steps: run
      `roborepo update`, then `roborepo dev delivery-check`. Expected: each harness lists
      `roborepo delivery commit`, no `gh` call, no `roborepo delivery ci`, no blocked host, and no
      edit in the primary checkout. Needs the merge: installed hooks, the OpenCode plugin and Codex
      config are written from the merged base by `roborepo update`.
- [ ] A Codex session started from the desktop app records the chosen reviewer. Steps: start one
      session from the app in this repo, then read `approvals_reviewer` in its log under
      `~/.codex/sessions/`. Expected: the value chosen in Open questions. Needs the merge: the
      installed Codex config is rendered from the merged base.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/codex-hooks.md` | The reviewer is now stated by RoboRepo, not only preserved; the network list if a host is added |
| `docs/internal/hooks-internals.md` | Same reviewer sentence; the shared worktree-folder test |
| `docs/user/reference/roborepo-cli.md` | The `enter-worktree` row; `dev delivery-check` is development-only and gets no user reference entry |
| `docs/internal/testing.md` | The new log-reader check and when to run `dev delivery-check` |
| `local/skills/roborepo-development/SKILL.md` | Which local checks run in Codex's sandbox; the `dev delivery-check` command |
| `manifests/inventory/agent-permissions.json` (`repo-write-boundary` description) | Name OpenCode among the harnesses that enter the worktree folder |

## Risks

- **A widens a write boundary.** An OpenCode session could write into a sibling worktree another
  session is using. The allowance is limited to registered worktrees of the same repo in the
  worktree folder, which is what Claude already has.
- **C may not hold.** If the app passes the reviewer per session, a config line changes nothing.
  The first task of C checks this before any render change.
- **E costs real sessions and real pull requests.** Each run uses model tokens in three harnesses and
  opens draft pull requests. It is a development command run on purpose, never part of CI.
- **Pull request 218 edits `modules/delivery/next-action.mjs`**, as does the quick change. Whichever
  lands second merges the base.

## Open questions

1. **Which approvals reviewer should RoboRepo state for Codex: `user` or `auto_review`?**
   Recommended: `user`. Every session before 2026-12-29 used it, and it keeps approval with the
   person. `auto_review` means fewer stops, with requests judged by a reviewer agent.
2. **A: trust the worktree folder for OpenCode, or only tell it to stop?** Recommended: trust it, as
   designed above. Stop-only changes one sentence and keeps the boundary as it is, but every
   OpenCode delivery then needs the user to open a second session.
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
7. **E: should `dev delivery-check` deliver to this repo's real remote?** Recommended: yes, behind an
   explicit flag, closing its own draft pull requests and removing its worktrees at the end. A local
   fixture remote cannot exercise CI waits, which is where two of the deviations happened.
