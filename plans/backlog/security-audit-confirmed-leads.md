---
id: qvcupvu0
next_action: Both design choices are decided; run /plan-promote on this plan to refine the checklist and move it to ready.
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
could not confirm because it ran no code. Hands-on tests on 2026-12-04 confirmed 13 of them, in
whole or in part, and dismissed 3. Most share one shape: a RoboRepo hook or rule approves an action that runs outside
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
- A command rule in the `allow` bucket covers only read-only subcommands or guarded commands
  that validate their own target.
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

| Group | Leads | Invariant |
| --- | --- | --- |
| A. Hook approvals | 4, 5, 11, 12 | A hook `allow` covers exactly the command it describes |
| B. Command rules | 2, 3 | The `allow` bucket holds read-only or guarded commands |
| C. Git calls | 2, 9, 10 | Repository-local config never makes RoboRepo's Git run a program |
| D. Portal | 8, 13, 14 | No framing, no script links, no GET side effects |
| E. Development-mode app root | 1 | An agent edit alone cannot change hook policy or hook-loaded code |
| F. Package activation | 7 | A package from an added source is active only after an explicit enable |

### A. Hook approvals (leads 4, 5, 11, 12)

| Hook | Invariant | Change | Regression test |
| --- | --- | --- | --- |
| `globals/system/hooks/claude/minimize-bash-output.mjs` and `globals/harnesses/codex/hooks/minimize-bash-output.mjs` | A rewrite approves only an anchored lint, typecheck, or build invocation, never a call with `dangerouslyDisableSandbox: true` | Match the program position (`tsc`, `npx tsc`, `pnpm [-r] [--filter X] build\|lint\|typecheck`) instead of a word anywhere; when `dangerouslyDisableSandbox` is true, emit nothing | `scripts/test/minimize-bash-output-check.mjs`: the four lead-4 commands and any rewrite with `dangerouslyDisableSandbox` get no `allow`; `pnpm build` and `npx tsc --noEmit` still rewrite |
| `globals/system/hooks/claude/minimize-bash-output.mjs` SAFE_PREFIXES | Auto-approval covers read-only inspection only | Drop `git branch`, `git mv`; refuse `--output`/`--output=` on `git diff\|log\|show`; refuse `sort -o`, `--output`, `--compress-program`, and a second operand to `uniq`; normalize script paths and refuse `..` segments | Same check file: each lead-5 command gets no `allow`; `git log \| sort`, `git diff --stat` still allowed |
| `globals/system/hooks/claude/protected-branch-push.mjs` and `globals/harnesses/codex/hooks/protected-branch-push.mjs` | `VERIFIED` means only that the destination refs are safe, so it never covers a push that names a transport program | `classifyPush` returns ask for `--receive-pack`, `--exec`, their `=` forms, and `-c` options before `push` | `scripts/test/protected-branch-push-check.mjs`: the three lead-11 forms return `ask`; a plain `git push backup feature` stays `allow`. `globals/harnesses/codex/hooks/permission-check.mjs` relays the `ask` |
| `globals/harnesses/claude/hooks/repo-write-scope.mjs` | The write zone is a project checkout, never the home folder or its ancestor; harness homes and Git internals always defer | Treat a repository root equal to `os.homedir()` or above it as no repository; before the in-zone `allow`, defer for harness homes (`~/.claude`, `~/.codex`, `~/.roborepo`), `~/.ssh`, `.git/`, `.claude/settings*.json`, and `.mcp.json` | `scripts/test/repo-write-scope-check.mjs`: the lead-12 targets get no `allow` with `$HOME/.git` present; an in-repo source file still gets `allow`; `.git/config` inside the checkout defers |

### B. Command rules (leads 2, 3)

Invariant: a command in the `allow` bucket of `manifests/inventory/agent-permissions.json` is either
read only, or a guarded command that validates its own target and runs no program the agent chose.
Any other command that mutates and runs outside the sandbox needs an `ask` rule.

The guarded behaviors already in `allow` are `plan-store-commands`, `plan-lifecycle`,
`guarded-delivery` and `check-github-identity`. Each command in them checks what it acts on (a plan
id, the current feature branch's pull request). Lead 2 showed one gap in that guarantee: `plans
sync-base` ran programs from the agent's repository config. Group C closes it; this group keeps
those behaviors in `allow`.

- Replace the `inspect-install` prefixes `[roborepo, telemetry]` and `[roborepo, git]` with the
  read-only leaves they were meant for (`telemetry status`, `telemetry report`, `git inventory`,
  `git worktrees archives`, and any other leaf under `manifests/platform/cli/command-definitions/`
  that reading its handler confirms is read only).
- Move `roborepo plans validate` and `roborepo plans repair` from `inspect-install` to
  `plan-store-commands`. Both act only on plan files in the plan store, and `repair` writes them
  (`modules/plan-suite/repair.mjs`), so they belong with the other guarded plan-store commands, not
  in a behavior described as read only.
- Add `ask` entries for `roborepo telemetry disable`, `telemetry purge`, and
  `roborepo git worktrees discard`, so the receipt step meets a person.
- Review `roborepo plans stop-servers`, the one `plan-lifecycle` command that signals processes:
  confirm it signals only servers it can tie to the plan's own worktree, or move it to `ask`.

Regression test: a check that renders the permissions and fails when an `allow` rule and an entry
in the sandbox exclusion list (`ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in
`scripts/harnesses/claude/sandbox-settings.mjs`) overlap in either direction: the allow rule is a
prefix of the excluded entry (lead 3's shape, `roborepo git` over `git worktrees`), or the excluded
entry is a prefix of the allow rule (lead 2's shape, `plans` over `plans sync-base`). The test
exempts overlaps by behavior id, using the four guarded behaviors above, plus a short list of
read-only leaves reviewed one by one (today only `roborepo git worktrees archives`, which lists
archives under the excluded `git worktrees`). A new command added to a guarded behavior is covered
by that behavior's review; any other new overlap fails until someone reviews it. The command definitions carry no read-only flag, so the exclusion list stands in for
"runs outside the sandbox".

### C. RoboRepo's own Git calls (leads 2, 9, 10)

Invariant: when RoboRepo inspects or merges in a repository whose config an agent can write, Git
runs no program configured in that repository's own config (hooks, fsmonitor, filter drivers).
Programs from the developer's global Git config, such as a Git LFS install, keep working: the
sandbox does not let an agent write `~/.gitconfig`.

- Move `modules/plan-suite/plan-git.mjs` `git()` onto `runGitProcessSync` from
  `modules/repositories/git-exec.mjs`, which already sets `core.hooksPath=/dev/null` and
  `core.fsmonitor=false`. Pass `timeoutMs: 60_000`, the timeout `plan-git.mjs` uses today, so
  merges are not cut off at the seam's 1.5-second default. Do the same for `gitDiffFingerprint` and the private `git()` helper in
  `scripts/cli/telemetry-capture.mjs`. The FOLLOW-UP comment in `git-exec.mjs` already names
  `telemetry-capture.mjs` as unmigrated; `plan-git.mjs` is a fourth copy it does not list.
- Neutralize filter drivers defined in the repository's local config, for both read-only scans and
  the `sync-base` merge: list `filter.*` keys with `git config --local --get-regexp` and pass
  `-c filter.<name>.clean=cat -c filter.<name>.smudge=cat -c filter.<name>.process=` for each.
  Drivers from global config still run, so Git LFS (which installs its driver there) keeps working.

Regression tests: `scripts/test/git-exec-identity-check.mjs` gains the lead-9 fixture (clean filter
marker must not appear after `defaultRunGit` status); a new check runs `roborepo plans sync-base`
and `telemetry capture` against the lead-2 and lead-10 fixtures and asserts no marker.

### D. Portal (leads 8, 13, 14)

| Lead | Invariant | Change | Regression test |
| --- | --- | --- | --- |
| 14 | Portal pages refuse to render in a frame | `send()` in `scripts/cli/portal-routes-http.mjs` sets `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on HTML responses | A portal route check asserts both headers on `/agents` |
| 8 | A package link is `http:` or `https:` | `normalizePackage` in `scripts/cli/package-catalog.mjs` drops `urls` entries with any other scheme; `portal/config/elements/config-item.js` sets `href` only for those schemes | Catalog check: a `javascript:` url is dropped; portal UI check: no anchor with a non-http(s) `href` |
| 13 | No route with side effects answers GET | Remove `/api/insights-llm` and its `loadInsightsLlm` handler; no portal client calls it. A later caller adds it back as a POST route, which the Origin and token guards cover | Route check: GET `/api/insights-llm` returns 404 and spawns nothing |

### E. Development-mode app root (lead 1)

Invariant: an agent's Write or Edit alone cannot change the permission policy or the code that
installed hooks load. A change takes effect only through a step that prompts the developer.

Two parts:

1. **Validate `temporaryLocations`** in the three hooks that read it
   (`globals/harnesses/claude/hooks/repo-write-scope.mjs` and both copies of
   `protected-branch-push.mjs`): refuse an entry that is the home folder, an ancestor of it, or `/`,
   and expand `~` and `~/` the same way in all three. This closes the cheapest escalation on its
   own.
2. **Stop trusting the live checkout.** `roborepo update`, which already has an `ask` rule, copies
   `agent-permissions.json` and the modules hooks import (today `modules/retention/`) under the state
   root. The five hooks that read `app-root.json` today (`repo-write-scope.mjs`, both copies of
   `protected-branch-push.mjs`, Codex `permission-check.mjs`, and `prune-side-session-notes.mjs`)
   read only that copy, never the checkout recorded there. A policy or hook-module edit in the development checkout
   applies after the next `roborepo update`.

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
- Create the telemetry spool and collector folders `0700` and files `0600`, as `scripts/cli/write-log.mjs`
  does.
- Add `--end-of-options` before config-derived revs in `modules/developer-runtime/git.mjs`.

## Implementation plan

- [ ] A: tighten `minimize-bash-output.mjs` (Claude and Codex) and extend its check
- [ ] A: refuse transport-program options in `protected-branch-push.mjs` (both copies) and extend its check
- [ ] A: bound the write zone and defer sensitive targets in `repo-write-scope.mjs`; extend its check
- [ ] B: narrow `inspect-install`, move `plans validate`/`plans repair` to `plan-store-commands`, add `ask` rules, review `plans stop-servers`, add the allow-vs-excluded render check
- [ ] C: migrate `plan-git.mjs` and `telemetry-capture.mjs` to the hardened seam
- [ ] C: neutralize repository-local filter drivers for scans and the sync-base merge (after the open question is answered); add marker fixtures
- [ ] D: framing headers, URL scheme allowlist, remove `/api/insights-llm`; add route and UI checks
- [ ] E1: validate `temporaryLocations` in the three hooks that read it
- [ ] E2: copy the policy manifest and hook-loaded modules at `roborepo update`; point hooks at the copy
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
- Neutralizing filters can misreport dirty state, or break a `sync-base` merge, in a repository
  whose filter driver is defined only in its local config. Such a repository is rare (Git LFS
  configures its driver globally); the Decision Log records why this was accepted.
- The hardened seam adds `--no-optional-locks` to plan-suite and telemetry Git calls; status reads
  then skip refreshing the index, which can make the next one slower.
- Moving hooks to a snapshot (E2) means a manifest edit in the development checkout no longer takes
  effect until `roborepo update`, which changes the development loop for RoboRepo itself.

## Open questions

Checks that need a person (harness or browser behavior an agent here cannot observe):

1. Resolved 2026-12-05: a hook `allow` does **not** skip the prompt for `dangerouslyDisableSandbox`.
   In a Default-mode session the developer ran `node -e "console.log(1)" -- --pretty tsc` (hook
   rewrote it and returned `allow`) and the control `node -e "console.log(2)"`, both with the
   sandbox disabled; Claude Code prompted for both. Leads 4/5 reach Claude only through
   sandbox-excluded commands (`gh`, `docker`), which still need the check below; the Codex copy is
   unaffected by this answer. (An earlier run in auto mode showed no prompt for either command,
   because the auto-mode reviewer decides there; it does not count.)
   Follow-up, same session and mode: `gh help "pnpm build"` (hook `allow`) ran with **no prompt**;
   the control `gh help "other"` prompted. So lead 4 is **confirmed** in Claude for
   sandbox-excluded commands: a `gh` or `docker` call that mentions a build word skips the prompt
   and runs outside the sandbox. Group A's fix stays first priority.
2. Resolved 2026-12-05: Claude Code's protected-path prompt **still appears** after a hook `allow`.
   In a Default-mode session in a throwaway git folder, repo-write-scope returned `allow` for all
   three Writes. The developer approved prompts for `.zshrc` and `.claude/settings.json`. The
   transcript timings agree: tool call to result took 0.5 s for the control `notes.txt`, 36.8 s
   for `.zshrc` and 3.4 s for `settings.json`. So lead 12's
   reach in Claude is limited to files outside Claude's protected list, and it needs `$HOME/.git`,
   which the owner's machine does not have. Whether `~/.ssh/authorized_keys` is on that list was not
   checked. The
   repo-write-scope fix in A stays, at lower priority.
3. Resolved 2026-12-05: lead 6 stays dismissed. A sandboxed `curl` sent through the sandbox's HTTP
   proxy, by plain request and by CONNECT, to a loopback listener got "Connection blocked by
   network allowlist" or a 403. Only a per-command `allowed_domains` entry, which the user or
   the auto-mode reviewer must approve, would open it. `codex sandbox` with the rendered
   `managed-workspace` profile (network disabled) could not connect either. An unsandboxed control
   reached the same listener.
4. Partly resolved 2026-12-05, in the desktop app's built-in Chromium 156 pane:
   - Lead 13: from `https://example.com`, a no-cors `fetch` to `127.0.0.1` failed and the listener
     logged nothing. Chrome's Local Network Access blocks public-to-loopback requests unless the
     user grants a prompt. Lead 13's confirmed reach stays any local origin, as tested earlier.
   - Lead 14: a public page's iframe of `/agents` stayed blank. An iframe from another local origin
     (`http://127.0.0.1:47125`) rendered the full Agents page, so a local page can frame the portal
     for clickjacking.
   - Lead 8: the developer clicked the fixture's `javascript:` link, which fetches a loopback
     listener with its `location.origin`. The listener logged no request and the portal tab's
     console was empty, so in this browser the link did not run in the portal's origin (or
     anywhere). This was observed, not asserted: the click itself left no trace. Lead 8's reach is
     low; the href allowlist in D stays as defense in depth.
   - None of these were checked in the developer's own Chrome, where Local Network Access may prompt
     instead of block.

   The fixes in D apply either way.

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: the install section already says "Installing never
  enables"; add that a package's own `defaultEnabled` is ignored for added sources.
- `manifests/inventory/agent-permissions.json`: update the `inspect-install` `description`, which
  says none of its commands mutate config, to match the narrowed list. No file under `docs/`
  describes these behaviors.
- The repo-local guidance for developing RoboRepo itself must say that edits to
  `agent-permissions.json` and hook-loaded modules apply after `roborepo update` (E2).

## Decision Log

- 2026-12-05 — **Hooks trust a copy, not the development checkout (E2).** The user chose this over
  prompting on writes to the manifest and hook-loaded modules. Prompting would fire on ordinary
  RoboRepo development, and sandboxed Bash writes inside the checkout would bypass it. Cost: those
  edits apply only after `roborepo update`.
- 2026-12-05 — **Neutralize only repository-local filter drivers (C).** The user chose this over
  refusing to scan or merge when a repository defines local filter drivers. Global drivers such as
  Git LFS keep working. Cost: a repository whose real filter lives only in local config shows wrong
  dirty state and merges unfiltered.
