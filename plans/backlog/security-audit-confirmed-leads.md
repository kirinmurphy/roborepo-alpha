---
id: qvcupvu0
next_action: Answer the two design questions under Open questions (how hooks trust the development checkout, and how read-only Git scans neutralize filters), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: ["x29i67oz", "4qzo8h0s", "permva27"]
reviewed_commit: 7f97d8eb8082a212497a230cde8b3fe1b47ba38a
worktree:
---

# Stop agents from approving their own way out of the sandbox

## Summary

RoboRepo installs hooks and permission rules that decide, on the developer's behalf, which agent
actions run without a prompt. The first security audit (run 1, December 2026) left 16 leads it
could not confirm because it ran no code. Hands-on tests on 2026-12-04 confirmed 12 of them, in
whole or in part. Most share one shape: a RoboRepo hook or rule approves an action that runs outside
the agent's sandbox, or that changes the policy governing the agent, without the developer seeing a
prompt.

This plan fixes the confirmed leads. Each fix names the rule it enforces (its invariant), the
smallest change that enforces it, and a regression test that fails today. The plan does not change
how permissions are presented or who owns them; Audit Global Agent Permissions Management
(`permva27`) covers that question.

## Context

Two layers keep an agent's commands from acting as the developer:

- **The harness sandbox.** Claude Code runs each Bash command under macOS Seatbelt. In the settings
  RoboRepo renders, the sandbox limits writes to the checkout and scratch folders and refuses local
  port binding (`allowLocalBinding: false`). Commands listed in `sandbox.excludedCommands` (for
  example `git push *`, `gh *`, `docker *`, `roborepo plans *`) run outside it.
- **Permission decisions.** A command that runs outside the sandbox goes through the normal
  permission flow: an `allow` rule or a PreToolUse hook that returns `allow` runs it with no prompt.
  A matching `ask` rule still prompts after a hook `allow`, and `deny` still blocks.

Hooks themselves run with the developer's full access, outside the sandbox (Claude Code sandboxing
docs). So any hook decision, and any code a hook loads, is trusted code.

Every lead below breaks that trust in one of two ways: an `allow` is wider than the command it was
written for, or the agent can change what a trusted hook loads or reads.

Test fixtures, scripts and raw output are in the scratch folder `audit-tests` (from
`roborepo scratch audit-tests`, file `TEST-LOG.md`). The table under Current state records the
evidence itself, so this plan does not depend on that folder surviving.

## Goals

- A RoboRepo hook `allow` approves only the command it was written to approve, and never a call
  that asks to leave the sandbox.
- A command rule in the `allow` bucket covers only read-only subcommands.
- RoboRepo's own Git calls never run programs configured by the repository they inspect.
- The policy and code that installed hooks load cannot be changed by an agent edit alone.
- A third-party package becomes active only after an explicit enable.
- Portal pages cannot be framed, package links cannot carry script, and no GET route spends LLM
  quota.

## Non-goals

- The three areas the audit did not reach. Audit the three areas the first security audit skipped
  (`x29i67oz`) owns them.
- Auditing the contents of third-party packages. Audit Every Third-Party Package Before It Installs
  or Updates (`4qzo8h0s`) owns that.
- A general isolated-execution sandbox for running untrusted code.
- Leads the tests did not reproduce (see Dismissed leads).

## Current state

Test environment: local `main` at `7f97d8eb`, Claude Code 2.1.309, Git 2.54.0 (Apple Git-157),
macOS. Every test used a throwaway `HOME` and `ROBOREPO_STATE_ROOT`; marker scripts only touched
files in the scratch folder.

Observed from a sandboxed Bash command in this repository:

| Check | Result |
| --- | --- |
| Bind `127.0.0.1:<port>` | `EPERM` |
| Connect to a loopback listener started outside the sandbox | refused (`EPERM`), with and without the proxy bypass |
| Create a file inside the checkout's own `.git/` | allowed |

### Confirmed leads

| Lead | What was tested | Observed | Group |
| --- | --- | --- | --- |
| 1 | Dev clone recorded as the app root; payloads into `repo-write-scope.mjs` and `protected-branch-push.mjs`; marker stub in `modules/retention/index.mjs` | Write to the retention module: `allow` ("Inside the current repository"). After adding `~/` to the clone's `temporaryLocations`, a Write to `~/.zshrc` from another repo flipped from `ask` to `allow`, and an unsandboxed `rm ~/somefile` lost its `ask`. The SessionStart prune hook ran the stub and wrote the marker | E |
| 2 | Nested repo plus linked worktree with `core.fsmonitor` set to a marker; `roborepo plans sync-base` from the worktree | Merge completed and the fsmonitor marker ran 4 times. The command matches `Bash(roborepo plans sync-base:*)` (allow) and `roborepo plans *` (sandbox excluded) | B, C |
| 3 | Worktree with an untracked file; `roborepo git worktrees discard <wt> --scope all`, then `--receipt <id> --apply` | The preview listed the file and returned a receipt; the apply removed the worktree. Rendered rules allow `Bash(roborepo git:*)` and `Bash(roborepo telemetry:*)`; the mutating leaves are sandbox-excluded; no `ask` rule names them | B |
| 4 | Payloads into Claude and Codex `minimize-bash-output.mjs` | `allow` for `node -e "…" --pretty tsc`, `python3 -c "…" tsc`, `gh issue list --search "pnpm build"`, `docker ps --filter "label=pnpm build"`; `dangerouslyDisableSandbox: true` carried through `updatedInput` | A |
| 5 | SAFE_PREFIXES payloads into the Claude hook | `allow` for `git log \| sort -o F`, `sort --compress-program=./x.sh`, `uniq - F`, `git diff --output=F`, `git branch -D x`, `bash scripts/install/../../x.sh`, `node scripts/cli/main.mjs …` | A |
| 7 | `file://` git source with a package declaring `defaultEnabled: true`; `package install --yes`, no enable, `config apply` | The package's rules marker reached `~/.codex/AGENTS.md`; the enabled registry stayed `packages: []`; the Config snapshot reports it `enabled` | F |
| 8 | Installed, not-enabled fixture package with `urls[0].url = "javascript:…"`; Agents page | The Remote tab renders the link icon with that `href`, `target=_blank`, `rel=noopener noreferrer` | D |
| 9 | Repo with `filter.x.clean` plus `.gitattributes` and a stat-dirty file; `defaultRunGit(status …)` from `modules/repositories/git-exec.mjs` | Clean-filter marker written (fsmonitor stayed off, as hardened) | C |
| 10 | Telemetry enabled; `roborepo telemetry capture` with a payload `cwd` in a repo with fsmonitor and a clean filter | Both markers written twice | C |
| 11 | Local bare remote with a recorded `HEAD`; `git push --receive-pack=./probe.sh backup feature` | Claude hook and Codex `permission-check.mjs` both return `allow` (also for `--exec=`); the real push ran the probe before failing to connect | A |
| 12 | `git init` in the throwaway `HOME`; Write payloads from `$HOME/notes` | `allow` ("Inside the current repository") for `~/.claude/settings.json`, `~/.zshrc`, `~/.ssh/authorized_keys` | A |
| 13 | Throwaway portal; GET `/api/insights-llm` with no token, from a different origin (`localhost` page to `127.0.0.1`) and same-origin | The AI CLI ran both times. No portal client calls this route | D |
| 14 | Response headers of `/agents` | Only `content-type` and `cache-control`; no `Content-Security-Policy`, no `X-Frame-Options` | D |

Leads 4, 5, 8, 12, 13 and 14 have a confirmed defect whose full reach depends on harness or browser
behavior the tests could not observe. Those checks are listed under Open questions; the fixes are
worth making either way because each defect breaks the invariant its own code comments state.

### Dismissed leads

| Lead | Claim | Why dismissed |
| --- | --- | --- |
| 6 | A sandboxed agent reads the portal token from page HTML and posts permission changes | The token is in the HTML, but a sandboxed Claude command cannot connect to loopback (`EPERM`). The route through the sandbox's HTTP proxy and the Codex sandbox were not tested; see Open questions |
| 7 (part) | A `hidden` package gets no Config row; a folder source self-enables on `source add` | On `main`, the Remote tab shows the hidden package with its switch, and `package source add <folder>` refuses a folder |
| 8 (part) | Adding a source alone puts the link on the page | On `main`, the Config snapshot lists only installed packages |
| 9 (part) | `log.showSignature` plus `gpg.program` runs during `git log --format=%ct` | Not tested (the fixture commit was unsigned); left to the filter work in group C to cover or rule out |
| 15 | A sandboxed process impersonates the portal and gets `roborepo web` to kill a chosen pid | A sandboxed command cannot bind a loopback port (`EPERM`), so it cannot answer the status probe |
| 16 | The dense-bash capture hook logs raw commands with default file modes | The package was removed in `6c5ed6fa`; the owner's machine has no capture folder and no leftover hook |

## Proposed design

The fixes fall into six groups. Each objective states its invariant, the change, and the test that
fails today.

```mermaid
flowchart LR
  A[A. Hook allows] --> I1[allow = exactly the described command]
  B[B. Command rules] --> I2[allow bucket = read-only leaves]
  C[C. Git calls] --> I3[inspected repo config never runs programs]
  E[E. Dev-mode app root] --> I4[agent edit alone cannot change hook policy or code]
  F[F. Packages] --> I5[active only after explicit enable]
  D[D. Portal] --> I6[no framing, no script links, no GET side effects]
```

### A. Hook approvals (leads 4, 5, 11, 12)

| Hook | Invariant | Change | Regression test |
| --- | --- | --- | --- |
| `minimize-bash-output.mjs` (Claude and Codex copies) | A rewrite approves only an anchored lint, typecheck, or build invocation, never a call with `dangerouslyDisableSandbox: true` | Match the program position (`tsc`, `npx tsc`, `pnpm [-r] [--filter X] build\|lint\|typecheck`) instead of a word anywhere; when `dangerouslyDisableSandbox` is true, emit nothing | `scripts/test/minimize-bash-output-check.mjs`: the four lead-4 commands and any rewrite with `dangerouslyDisableSandbox` get no `allow`; `pnpm build` and `npx tsc --noEmit` still rewrite |
| `minimize-bash-output.mjs` SAFE_PREFIXES | Auto-approval covers read-only inspection only | Drop `git branch`, `git mv`; refuse `--output`/`--output=` on `git diff\|log\|show`; refuse `sort -o`, `--output`, `--compress-program`, and a second operand to `uniq`; normalize script paths and refuse `..` segments | Same check file: each lead-5 command gets no `allow`; `git log \| sort`, `git diff --stat` still allowed |
| `protected-branch-push.mjs` (Claude and Codex copies) | `VERIFIED` means only that the destination refs are safe, so it never covers a push that names a transport program | `classifyPush` returns ask for `--receive-pack`, `--exec`, their `=` forms, and `-c` options before `push` | `scripts/test/protected-branch-push-check.mjs`: the three lead-11 forms return `ask`; a plain `git push backup feature` stays `allow`. Codex `permission-check.mjs` relays the `ask` |
| `repo-write-scope.mjs` | The write zone is a project checkout, never the home folder or its ancestor; harness homes and Git internals always defer | Treat a repository root equal to `os.homedir()` or above it as no repository; before the in-zone `allow`, defer for harness homes (`~/.claude`, `~/.codex`, `~/.roborepo`), `~/.ssh`, `.git/`, `.claude/settings*.json`, and `.mcp.json` | `scripts/test/repo-write-scope-check.mjs`: the lead-12 targets get no `allow` with `$HOME/.git` present; an in-repo source file still gets `allow`; `.git/config` inside the checkout defers |

### B. Command rules (leads 2, 3)

Invariant: a command in the `allow` bucket of `manifests/inventory/agent-permissions.json` is read
only. A mutating command that also runs outside the sandbox needs an `ask` rule.

- Replace the `inspect-install` prefixes `[roborepo, telemetry]` and `[roborepo, git]` with the
  read-only leaves they were meant for (`telemetry status`, `telemetry report`, `git inventory`,
  `git worktrees archives`, and any other leaf under `manifests/platform/cli/command-definitions/`
  that reading its handler confirms is read only).
- Add `ask` entries for `roborepo telemetry disable`, `telemetry purge`, and
  `roborepo git worktrees discard`, so the receipt step meets a person.
- Keep `roborepo plans sync-base` in `allow`; group C removes what made it dangerous.

Regression test: a check that renders the permissions and asserts that no `allow` rule is a prefix
of any command path that is both sandbox-excluded and mutating. The test reads the command
definitions under `manifests/platform/cli/command-definitions/` and the excluded list from
`scripts/harnesses/claude/sandbox-settings.mjs`, so a new mutating command trips it without editing
the test.

### C. RoboRepo's own Git calls (leads 2, 9, 10)

Invariant: when RoboRepo inspects or merges in a repository whose config an agent can write, Git
runs no repository-configured program (hooks, fsmonitor, filter drivers).

- Move `modules/plan-suite/plan-git.mjs` `git()` onto `runGitProcessSync` from
  `modules/repositories/git-exec.mjs`, which already sets `core.hooksPath=/dev/null` and
  `core.fsmonitor=false`. Do the same for `gitDiffFingerprint` and the private `git()` helper in
  `scripts/cli/telemetry-capture.mjs`. The FOLLOW-UP comment in `git-exec.mjs` already names
  `telemetry-capture.mjs` as unmigrated; `plan-git.mjs` is a fourth copy it does not list.
- Neutralize filter drivers in the hardened seam for read-only commands (`status`, `diff`, `log`).
  How is an open design question below, because Git has no single switch for it.

Regression tests: `scripts/test/git-exec-identity-check.mjs` gains the lead-9 fixture (clean filter
marker must not appear after `defaultRunGit` status); a new check runs `roborepo plans sync-base`
and `telemetry capture` against the lead-2 and lead-10 fixtures and asserts no marker.

### D. Portal (leads 8, 13, 14)

| Lead | Invariant | Change | Regression test |
| --- | --- | --- | --- |
| 14 | Portal pages refuse to render in a frame | `send()` in `scripts/cli/portal-routes-http.mjs` sets `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on HTML responses | A portal route check asserts both headers on `/agents` |
| 8 | A package link is `http:` or `https:` | `normalizePackage` in `scripts/cli/package-catalog.mjs` drops `urls` entries with any other scheme; `config-item.js` sets `href` only for those schemes | Catalog check: a `javascript:` url is dropped; portal UI check: no anchor with a non-http(s) `href` |
| 13 | No route with side effects answers GET | Remove `/api/insights-llm` and its `loadInsightsLlm` handler; no portal client calls it. A later caller adds it back as a POST route, which the Origin and token guards cover | Route check: GET `/api/insights-llm` returns 404 and spawns nothing |

### E. Development-mode app root (lead 1)

Invariant: an agent's Write or Edit alone cannot change the permission policy or the code that
installed hooks load. A change takes effect only through a step that prompts the developer.

Two parts:

1. **Validate `temporaryLocations`** in both hooks that read it: refuse an entry that is the home
   folder, an ancestor of it, or `/`, and expand `~` and `~/` the same way in
   `repo-write-scope.mjs` and `protected-branch-push.mjs`. This closes the cheapest escalation
   whatever is chosen in part 2.
2. **Stop trusting the live checkout.** The recommended option is in Open questions: hooks read a
   snapshot of `agent-permissions.json` and the hook-loaded modules that `roborepo update` (an `ask`
   rule) copies under the state root, instead of reading the checkout recorded in `app-root.json`.

Regression tests: `repo-write-scope-check.mjs` and `protected-branch-push-check.mjs` with a `~/`
entry keep asking; for part 2, a check that edits the recorded checkout's manifest and asserts the
hook's decision does not change until the snapshot is refreshed.

### F. Package activation (lead 7)

Invariant: only a bundled package can be on by default. A package from any added source is active
only after `roborepo package enable` or a portal switch.

- `selectedRootIds` in `scripts/cli/package-state.mjs` honors `defaultEnabled` only for packages
  whose source is built in.
- The install preview (`contentsSummary` in `scripts/cli/package-source-git.mjs`) shows
  `defaultEnabled` and `presentation.visibility` when a third-party manifest sets them, with a note
  that RoboRepo ignores the first.

Regression test: `scripts/test/package-catalog-check.mjs` (or the package-state check) installs the
lead-7 fixture without enabling it and asserts it is not in `effectiveEnabledIds` and its rules do
not render.

### Lower priority: hardening from the audit report

These are not confirmed leads. Do them after A–F if time allows, each with its own small test.

- Portal: refuse an `Origin` whose port is not the portal's; refuse a request with no `Host`.
- `setCommandBucket` in `scripts/cli/config-mutate.mjs`: refuse `*` and tokens with characters
  that break TOML.
- Create the telemetry spool and collector folders `0700` and files `0600`, as `write-log.mjs`
  does.
- Add `--end-of-options` before config-derived revs in `modules/developer-runtime/git.mjs`.

## Implementation plan

- [ ] A: tighten `minimize-bash-output.mjs` (Claude and Codex) and extend its check
- [ ] A: refuse transport-program options in `protected-branch-push.mjs` (both copies) and extend its check
- [ ] A: bound the write zone and defer sensitive targets in `repo-write-scope.mjs`; extend its check
- [ ] B: narrow `inspect-install`, add `ask` rules, add the allow-vs-excluded render check
- [ ] C: migrate `plan-git.mjs` and `telemetry-capture.mjs` to the hardened seam
- [ ] C: neutralize filter drivers for read-only scans (after the open question is answered); add marker fixtures
- [ ] D: framing headers, URL scheme allowlist, remove `/api/insights-llm`; add route and UI checks
- [ ] E1: validate `temporaryLocations` in both hooks
- [ ] E2: implement the chosen app-root trust option
- [ ] F: restrict `defaultEnabled` to bundled packages; show both fields in the install preview
- [ ] Lower-priority hardening items
- [ ] Rerun the confirmed-lead fixtures from Current state against the branch and record results

## Validation

- Each regression test named above fails on `main` at `7f97d8eb` and passes on the branch.
- `npm test` and the repository health check pass (the change touches hooks, permission manifests
  and generated settings, so the full gate applies).
- Rerunning the lead fixtures against the branch gives: no `allow` for any lead-4, 5, 11 or 12
  payload; no marker for leads 1, 2, 9, 10; lead 3's apply prompts; lead 7's rules do not render;
  `/agents` carries the framing headers; GET `/api/insights-llm` spawns nothing.
- Ordinary work keeps working without new prompts: `pnpm build`, `npx tsc --noEmit`, a plain
  feature-branch push, in-repo edits, `roborepo plans sync-base` in a real plan worktree, Runtime
  dirty state for a repo without filters.

## Risks

- Tightening hook allows can add prompts for commands people run often. The Validation list names
  the common ones to keep prompt-free.
- Neutralizing filters can misreport dirty state for repositories that rely on them (Git LFS); see
  Open questions.
- Moving hooks to a snapshot (E2) means a manifest edit in the development checkout no longer takes
  effect until `roborepo update`, which changes the development loop for RoboRepo itself.

## Open questions

Design decisions:

1. **How should hooks trust the development checkout (E2)?**
   - **Snapshot at update (recommended):** `roborepo update` copies the manifest and hook-loaded
     modules under the state root; hooks read only that copy. Gains: every policy change passes an
     `ask` rule. Costs: a manifest edit needs an update before it applies.
   - **Prompt on writes:** `repo-write-scope.mjs` asks before writes to the manifest and hook-loaded
     modules in the recorded checkout. Gains: no new copy step. Costs: frequent prompts while
     developing RoboRepo, and Bash writes from the sandbox (allowed inside the checkout) bypass it.
2. **How should read-only Git scans neutralize filter drivers (C)?**
   - **Override each configured driver (recommended):** list `filter.*` keys with
     `git config --get-regexp` and pass `-c filter.<name>.clean=cat -c filter.<name>.process=` for
     each. Gains: no program runs. Costs: a stat-dirty LFS file may show as modified until Git
     refreshes its index.
   - **Skip repositories that define filters:** report dirty state as unknown there. Gains: no
     wrong answer. Costs: no dirty state for LFS repositories.

Checks that need a person (harness or browser behavior an agent here cannot observe):

3. Lead 4/5: in a Claude Code session with the generated settings, does a hook `allow` skip the
   prompt for a Bash call with `dangerouslyDisableSandbox: true`? Run
   `node -e "console.log(1)" --pretty tsc` with the sandbox disabled and note whether a prompt
   appears. The fix in A applies either way; the answer sets how urgent it is.
4. Lead 12: in a session started under a git-tracked folder, does Claude Code's protected-path
   prompt for `.zshrc` or `.claude/settings.json` still appear when the hook returns `allow`?
5. Lead 6: can a sandboxed command reach `127.0.0.1:<port>` through the sandbox's HTTP proxy, and
   can a Codex sandboxed exec connect to loopback? A yes reopens lead 6 (the portal token).
6. Leads 8, 13, 14 in the developer's browser: does a `javascript:` link with `target=_blank` run in
   the portal origin; can a public HTTPS page send a no-cors GET to `http://127.0.0.1:4317`; can it
   frame `/agents`? The fixes in D apply either way.

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: the install section already says "Installing never
  enables"; add that a package's own `defaultEnabled` is ignored for added sources.
- `manifests/inventory/agent-permissions.json`: update the `inspect-install` `description`, which
  says none of its commands mutate config, to match the narrowed list. No file under `docs/`
  describes these behaviors.
- If E2 lands as a snapshot, the development guide for RoboRepo itself must say that manifest and
  hook-module edits apply after `roborepo update`.
