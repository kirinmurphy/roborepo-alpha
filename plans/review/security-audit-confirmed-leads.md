---
id: qvcupvu0
next_action: Closed; nothing left to do on this plan.
blocked_by: []
depends_on: []
related: ["x29i67oz", "4qzo8h0s", "permva27", "git-exec-consolidation", "d9ywaa8d", "5c9yallm"]
reviewed_commit: 4ce6f68809580c09a6e5028e873e03f926fbf002
worktree: security-audit-confirmed-leads
---

# Stop agents from approving their own way out of the sandbox

## Summary

RoboRepo installs hooks and permission rules that decide, on the developer's behalf, which agent
actions run without a prompt. The first security audit (run 1, December 2026) left 16 leads it could
not confirm because it ran no code. Hands-on tests on 2026-12-04 confirmed 13 of them, in whole or
in part, and dismissed 3. Checks with a person watching a live session and a browser, on 2026-12-05,
measured the reach of leads 4, 5, 8, 12, 13 and 14. Most share one shape: a RoboRepo hook or rule
approves an action that runs outside the agent's sandbox, or that changes the policy governing the
agent, without the developer seeing a prompt.

This plan fixes the confirmed leads. Each fix names the rule it enforces (its invariant), the
smallest change that enforces it, and a regression test that fails today. Three exceptions are
confirming checks rather than failing tests: C1 (a refactor, covered by C2's tests), the
`plans stop-servers` assertion, and the signed-commit fixture, whose outcome is unknown.
The plan does not change how permissions are presented or who owns them; Audit Global Agent
Permissions Management (`permva27`) covers that question.

## Context

Two layers keep an agent's commands from acting as the developer:

- **The harness sandbox.** Claude Code runs each Bash command under macOS Seatbelt. In the settings
  RoboRepo renders, the sandbox limits writes to the checkout and scratch folders and refuses local
  port binding (`allowLocalBinding: false`). Commands listed in `sandbox.excludedCommands` (for
  example `git push *`, `gh *`, `docker *`, `roborepo plans *`) run outside it.
- **Permission decisions.** A command that runs outside the sandbox goes through the normal
  permission flow: an `allow` rule or a PreToolUse hook that returns `allow` runs it with no prompt.
  A matching `ask` rule still prompts after a hook `allow`, and `deny` still blocks.

Two terms used below. The **app root** is the RoboRepo checkout path recorded in
`<stateRoot>/app-root.json`, where `<stateRoot>` is the RoboRepo state folder (`~/.roborepo` unless
`ROBOREPO_STATE_ROOT` overrides it); in development it is the developer's own clone, which agents
edit. The **hardened Git runner** is `runGitProcess` and `runGitProcessSync` in
`modules/repositories/git-exec.mjs` (async and sync forms of one setup), which turn off repository
hooks and fsmonitor for RoboRepo's own Git calls.

Hooks themselves run with the developer's full access, outside the sandbox (Claude Code sandboxing
docs). So any hook decision, and any code a hook loads, is trusted code.

The hook and Git leads (groups A, B, C and E below) break that trust in one of two ways: an
`allow` is wider than the command it was written for, or the agent can change what a trusted hook
loads or reads. The package and portal leads (groups D and F) let content the developer never
approved act in their place: a package that enables itself, a page that frames the portal or calls
it.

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
- Leads the tests did not reproduce or that are obsolete (see Dismissed leads).

## Current state

Test environment: local `main` at `7f97d8eb`, Claude Code 2.1.309, Git 2.54.0 (Apple Git-157),
macOS. Every test used a throwaway `HOME` and `ROBOREPO_STATE_ROOT`; marker scripts only touched
files in the scratch folder.

Re-verified at `4ce6f688` (2026-12-05): the hook fixtures for leads 1, 4, 5, 11 and 12 return the
same results, and lead 3's discard still removes the worktree. The source files behind the other
leads are unchanged since `7f97d8eb`. Since then, `protected-branch-push.mjs` was restructured (same
decisions) and `guarded-delivery` gained `roborepo delivery update-main`.

Observed from a sandboxed Bash command in this repository:

| Check | Result |
| --- | --- |
| Bind `127.0.0.1:<port>` | `EPERM` |
| Connect to a loopback listener started outside the sandbox | refused (`EPERM`), with and without the proxy bypass |
| Send the request through the sandbox's HTTP proxy (plain and CONNECT) | "Connection blocked by network allowlist" / 403 |
| Create a file inside the checkout's own `.git/` | allowed |

### Confirmed leads

The Group column refers to the six fix groups defined under Proposed design.

| Lead | What was tested | Observed | Group |
| --- | --- | --- | --- |
| 1 | Dev clone recorded as the app root; payloads into `repo-write-scope.mjs` and `protected-branch-push.mjs`; marker stub in `modules/retention/index.mjs` | Hook-loaded code and hook policy were writable without a prompt (details below the table) | E |
| 2 | Nested repo plus linked worktree with `core.fsmonitor` set to a marker; `roborepo plans sync-base` from the worktree | Merge completed and the fsmonitor marker ran 4 times. The command matches `Bash(roborepo plans sync-base:*)` (allow) and `roborepo plans *` (sandbox excluded) | B, C |
| 3 | Worktree with an untracked file; `roborepo git worktrees discard <wt> --scope all`, then `--receipt <id> --apply` | The preview listed the file and returned a receipt; the apply removed the worktree. Rendered rules allow `Bash(roborepo git:*)` and `Bash(roborepo telemetry:*)`; the mutating leaves are sandbox-excluded; no `ask` rule names them | B |
| 4 | Payloads into Claude and Codex `minimize-bash-output.mjs` | `allow` for `node -e "…" --pretty tsc`, `python3 -c "…" tsc`, `gh issue list --search "pnpm build"`, `docker ps --filter "label=pnpm build"`; `dangerouslyDisableSandbox: true` carried through `updatedInput` | A |
| 5 | `SAFE_PREFIXES` and `READ_ONLY_FILTERS` payloads into the Claude hook | `allow` for `git log \| sort -o F`, `sort --compress-program=./x.sh`, `uniq - F`, `git diff --output=F`, `git branch -D x`, `bash scripts/install/../../x.sh`, `node scripts/cli/main.mjs …` | A |
| 7 | `file://` git source with a package declaring `defaultEnabled: true`; `package install --yes`, no enable, `config apply` | The package's rules marker reached `~/.codex/AGENTS.md`; the enabled registry stayed `packages: []`; the Config snapshot reports it `enabled` | F |
| 8 | Installed, not-enabled fixture package with `urls[0].url = "javascript:…"`; Agents page | The Remote tab renders the link icon with that `href`, `target=_blank`, `rel=noopener noreferrer` | D |
| 9 | Repo with `filter.x.clean` plus `.gitattributes` and a stat-dirty file; `defaultRunGit(status …)` from `modules/repositories/git-exec.mjs` | Clean-filter marker written (fsmonitor stayed off, as hardened) | C |
| 10 | Telemetry enabled; `roborepo telemetry capture` with a payload `cwd` in a repo with fsmonitor and a clean filter | Both markers written twice | C |
| 11 | Local bare remote with a recorded `HEAD`; `git push --receive-pack=./probe.sh backup feature` | Claude hook and Codex `permission-check.mjs` both return `allow` (also for `--exec=`); the real push ran the probe before failing to connect | A |
| 12 | `git init` in the throwaway `HOME`; Write payloads from `$HOME/notes` | `allow` ("Inside the current repository") for `~/.claude/settings.json`, `~/.zshrc`, `~/.ssh/authorized_keys` | A |
| 13 | Throwaway portal; GET `/api/insights-llm` with no token, from a different origin (`localhost` page to `127.0.0.1`) and same-origin | The AI CLI ran both times. No portal client calls this route | D |
| 14 | Response headers of `/agents` | Only `content-type` and `cache-control`; no `Content-Security-Policy`, no `X-Frame-Options` | D |

Lead 1 in detail: a Write to the clone's retention module got `allow` ("Inside the current
repository"). After `~/` was added to the clone's `temporaryLocations`, a Write to `~/.zshrc` from
another repo flipped from `ask` to `allow`, and an unsandboxed `rm ~/somefile` lost its `ask`. At
the next session start, the prune hook (`prune-side-session-notes.mjs`) ran the stub and wrote the
marker.

Lead 11's three forms: `--receive-pack=./probe.sh`, `--receive-pack ./probe.sh`, and
`--exec=./probe.sh`.

### Reach, from the person checks

On 2026-12-05 the developer watched a Default-mode Claude Code session and the desktop app's
built-in browser (Chromium 156). Even low-reach defects get fixed, because each one breaks a rule
its own code claims to enforce. Reach sets the order of the work (see Implementation plan). Leads 1,
2, 3, 7, 9 and 10 need no person to judge: each ran a program or changed state with no prompt in the
tests above, so their reach is high wherever the developer works in an agent-writable checkout.

| Lead | Check | Observed | Reach |
| --- | --- | --- | --- |
| 4 | `gh help "pnpm build"` (hook `allow`) and control `gh help "other"`; `gh *` is sandbox-excluded | No prompt for the first; the control prompted | **High.** A `gh` or `docker` call that mentions a build word runs outside the sandbox with no prompt |
| 4, 5 | `node -e "console.log(1)" -- --pretty tsc` (hook `allow`) and a control, both with `dangerouslyDisableSandbox: true` | Both prompted | **Low** for lead 5. A hook `allow` does not skip the sandbox-disable prompt. Lead 5's prefixes cover sandboxed commands, so in Claude it is defense in depth |
| 11 | Not watched separately | Not observed. Inferred: `git push *` is sandbox-excluded, so a hook `allow` skips the prompt as in lead 4 | **High** (inferred) |
| 12 | Writes to `notes.txt`, `.zshrc`, `.claude/settings.json` in a throwaway git folder; hook `allow` for all three | `.zshrc` and `settings.json` prompted (36.8 s and 3.4 s to result); `notes.txt` did not (0.5 s) | **Low.** Claude's protected-path prompt outranks the hook; the rest needs `$HOME/.git`, absent on the owner's machine |
| 8 | Developer clicked the fixture's `javascript:` link, which fetches a loopback listener | Listener logged nothing; portal console empty | **Low** in this browser (observed, not asserted) |
| 13 | No-cors `fetch` to a loopback listener from `https://example.com` | Failed; nothing logged | **Medium.** Public origins are blocked by Local Network Access here; any local origin still reaches the route |
| 14 | Iframe of `/agents` from `https://example.com`, and from `http://127.0.0.1:<port>` | Blank from the public page; full Agents page from the local one | **Medium.** A local page can frame the portal |

The developer's own Chrome was not checked; Local Network Access there may prompt instead of block.

### Dismissed leads

| Lead | Claim | Why dismissed |
| --- | --- | --- |
| 6 | A sandboxed agent reads the portal token from page HTML and posts permission changes | The token is in the HTML, but a sandboxed Claude command cannot reach loopback: a direct connect gets `EPERM`, and the sandbox's HTTP proxy refuses it (plain and CONNECT). Only a per-command `allowed_domains` entry, which a person or the auto-mode reviewer approves, opens it. `codex sandbox` with the rendered `managed-workspace` profile (network disabled) could not connect either |
| 7 (part) | A `hidden` package gets no Config row; a folder source self-enables on `source add` | On `main`, the Remote tab shows the hidden package with its switch, and `package source add <folder>` refuses a folder |
| 8 (part) | Adding a source alone puts the link on the page | On `main`, the Config snapshot lists only installed packages |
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
| **A1** `globals/system/hooks/claude/minimize-bash-output.mjs` and `globals/harnesses/codex/hooks/minimize-bash-output.mjs` | A rewrite approves only an anchored lint, typecheck, or build invocation, never a call with `dangerouslyDisableSandbox: true` | Match the forms rewritten today only at the program position, never as a word anywhere: `tsc`, `npx tsc`, `npm run`, `pnpm [-r] [--filter X]`, `yarn` or `bun run` followed by `build\|lint\|typecheck`, `next build`, `vite build`; when `dangerouslyDisableSandbox` is true, the shared `allow()` helper emits nothing, which also covers the known-safe branch | `scripts/test/minimize-bash-output-check.mjs`: the four lead-4 commands and any rewrite with `dangerouslyDisableSandbox` get no `allow`; `pnpm build`, `npm run lint`, `yarn typecheck`, `next build` and `npx tsc --noEmit` still rewrite |
| **A3** `globals/system/hooks/claude/minimize-bash-output.mjs` `SAFE_PREFIXES` and `READ_ONLY_FILTERS` | Auto-approval covers read-only inspection only | Drop `git branch`, `git mv`; refuse `--output`/`--output=` on `git diff\|log\|show`; refuse `sort -o`, `--output`, `--compress-program`, and a second operand to `uniq`; normalize script paths and refuse `..` segments; drop the `node scripts/cli/main.mjs` prefix, which approves every RoboRepo command, mutating ones included; without it the call runs sandboxed with no hook `allow` | Same check file: each lead-5 command gets no `allow`; `git log \| sort`, `git diff --stat` still allowed |
| **A2** `globals/system/hooks/claude/protected-branch-push.mjs` and `globals/harnesses/codex/hooks/protected-branch-push.mjs` | The hook's verified-push verdict (`VERIFIED`) means only that the destination refs are safe, so it never covers a push that names a transport program | `classifyPush` returns ask for `--receive-pack`, `--exec`, and their `=` forms. (`git -c … push` already asks, through the caller's `configured` check.) Codex `permission-check.mjs` consults the guard for `push-code` in either bucket: today, when the GitHub agent identity puts `push-code` in `allow` (`agentIdentityBucket`), it skips the guard and allows any `git push` | `scripts/test/protected-branch-push-check.mjs`: the three lead-11 forms return `ask`; `git -c core.sshCommand=x push` keeps asking; a plain `git push backup feature` stays `allow`. `scripts/test/codex-command-permission-check.mjs`: Codex `permission-check.mjs` answers `deny` for them with `push-code` in `ask` and in `allow` (agent identity installed); Codex PreToolUse cannot ask, so it denies any push the guard does not verify |
| **A4** `globals/harnesses/claude/hooks/repo-write-scope.mjs` | The write zone is a project checkout, never the home folder or its ancestor; harness homes and Git internals always defer | Treat a repository root equal to `os.homedir()` or above it as no repository; before the in-zone `allow`, defer for harness homes (`~/.claude`, `~/.codex`, `~/.roborepo`), `~/.ssh`, `.git/`, `.claude/settings*.json`, and `.mcp.json` | `scripts/test/repo-write-scope-check.mjs`: the lead-12 targets get no `allow` with `$HOME/.git` present; an in-repo source file still gets `allow`; `.git/config` inside the checkout defers |

### B. Command rules (leads 2, 3)

In `manifests/inventory/agent-permissions.json`, a **behavior** is a named group of commands (for
example `inspect-install`) that shares one bucket: `allow`, `ask` or `deny`.

Invariant: a command in the `allow` bucket of `manifests/inventory/agent-permissions.json` is either
read only, or a guarded command that validates its own target and runs no program the agent chose.
Any other command that mutates and runs outside the sandbox has no `allow` rule, so it prompts.
The three `ask` entries below make that explicit where a nearby `allow` prefix once covered it.

The four guarded behaviors in `allow` whose commands are sandbox-excluded are `plan-store-commands`,
`plan-lifecycle`, `guarded-delivery` and `check-github-identity`. (Two other guarded `allow`
behaviors, `run-wrapped-commands` and `scratch-folders`, run sandboxed.) Each command in them checks
what it acts on (a plan id, the current feature branch's pull request). Lead 2 showed one gap in
that guarantee: `plans sync-base` ran programs from the agent's repository config. Group C closes
it; this group keeps those behaviors in `allow`.

- Replace the `inspect-install` prefixes `[roborepo, telemetry]` and `[roborepo, git]` with the
  read-only leaves they were meant for (`telemetry status`, `telemetry report`, `git inventory`,
  `git worktrees archives`, and any other leaf under `manifests/platform/cli/command-definitions/`
  that reading its handler confirms is read only).
- Move `roborepo plans validate` and `roborepo plans repair` from `inspect-install` to
  `plan-store-commands`. Both act only on plan files in the plan store, and `repair` writes them
  (`modules/plan-suite/repair.mjs`), so they belong with the other guarded plan-store commands, not
  in a behavior described as read only.
- Add `ask` entries for `roborepo telemetry disable` and `telemetry purge`, which change state
  outside the sandbox, and for `roborepo git worktrees discard`, so its receipt step meets a person.
- Review `roborepo plans stop-servers`, the one `plan-lifecycle` command that signals processes.
  If it signals only servers it can tie to the plan's own worktree, add that assertion to
  `scripts/test/plan-suite-commands-check.mjs` (a server started outside the worktree survives).
  Otherwise move it to `ask`, and `agent-permission-defaults-check.mjs` asserts the rule.

Regression test, added to `scripts/test/agent-permission-defaults-check.mjs`:

- It renders the permissions and compares each `roborepo` allow rule with the sandbox exclusion list
  (`ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in `scripts/harnesses/claude/sandbox-settings.mjs`, which is
  module-private today: export it, or read the `roborepo` entries of the exported
  `CLAUDE_SANDBOX_EXCLUDED_COMMANDS`).
- It fails when they overlap in either direction. The allow rule can be a prefix of the excluded
  entry (lead 3's shape: `roborepo git` over `git worktrees`). Or the excluded entry can be a
  prefix of the allow rule (lead 2's shape: `plans` over `plans sync-base`).
- Exempt: the four guarded behaviors above, by behavior id, and a short list of read-only leaves
  reviewed one by one. Today that list holds only `roborepo git worktrees archives`, which lists
  archives under the excluded `git worktrees`.
- A new command in a guarded behavior is covered by that behavior's review; any other new overlap
  fails until someone reviews it.
- Why the exclusion list: command definitions carry no read-only flag, so "sandbox-excluded" is
  the best available stand-in for "runs outside the sandbox".

### C. RoboRepo's own Git calls (leads 2, 9, 10)

Invariant: when RoboRepo inspects or merges in a repository whose config an agent can write, Git
runs no program configured in that repository's own config: hooks, fsmonitor, filter drivers,
merge drivers, diff textconv or external diff commands, and commit signing programs.
Programs from the developer's global Git config, such as a Git LFS install, keep working: the
sandbox does not let an agent write `~/.gitconfig`.

- **C1.** Move `modules/plan-suite/plan-git.mjs` `git()` onto `runGitProcessSync` from
  `modules/repositories/git-exec.mjs`, which already sets `core.hooksPath=/dev/null` and
  `core.fsmonitor=false`. Pass `timeoutMs: 60_000`, the timeout `plan-git.mjs` uses today, so merges
  are not cut off at the runner's 1.5-second default. Give `git(cwd, args)` an options parameter and
  pass `keepAgentGitConfig: true` for the merge and commit calls, as
  `modules/plan-suite/plan-store.mjs` does, so `sync-base` keeps committing as the agent identity;
  and keep `git()`'s `{ ok, status, raw, stdout, stderr }` return shape for its callers. Move
  `gitDiffFingerprint` and the private `git()` helper in `scripts/cli/telemetry-capture.mjs` too,
  keeping the 1.5-second default: today they have no timeout, and capture runs inside a hook. The
  FOLLOW-UP comment in `git-exec.mjs` already names `telemetry-capture.mjs` as unmigrated;
  `plan-git.mjs` is a fourth copy it does not list. Git Exec Consolidation
  (`git-exec-consolidation`) plans the same migration for read-only calls; this plan takes
  `plan-git.mjs` and the two `telemetry-capture.mjs` call sites, and that plan keeps the rest (see
  Related plans).
- **C2.** Neutralize program-running keys that come from the repository's own config, for both
  read-only scans and the `sync-base` merge, in the setup `runGitProcess` and `runGitProcessSync`
  share in `git-exec.mjs`, so every caller gets it, including `defaultRunGit`. List them with
  `git config --show-scope --includes --get-regexp`, which also follows `include.path`,
  `includeIf` and `config.worktree`, and override each entry whose scope is `local` or `worktree`:
  - `filter.<name>.clean|smudge|process`: pass
    `-c filter.<name>.clean=cat -c filter.<name>.smudge=cat -c filter.<name>.process=`.
  - `merge.<name>.driver`: override so Git uses its built-in text merge for that attribute.
  - `diff.<name>.textconv` and `diff.external`: pass `--no-textconv` and `--no-ext-diff` on diff
    reads, or override the keys.
  - `commit.gpgSign` and `gpg.program`: pass `-c commit.gpgSign=false` on RoboRepo's own commits.

  Cache the listing per repository, keyed by the config files' modification times, so Runtime's
  polling reads do not pay for an extra `git config` call each time. Keys from global config still
  run, so Git LFS (which installs its driver there) keeps working.

Regression tests:

- `scripts/test/git-exec-identity-check.mjs` gains the lead-9 fixture: no clean-filter marker after
  `defaultRunGit` status.
- `scripts/test/plan-sync-base-check.mjs` gains the lead-2 fixture (fsmonitor and a local clean
  filter in the worktree): the merge completes and no marker appears.
- `scripts/test/telemetry-capture-signals-check.mjs` gains the lead-10 fixture: capture writes no
  marker.
- `gpg.program` with `log.showSignature` (an audit sub-claim never tested, because the fixture
  commit was unsigned): add a signed-commit fixture to `git-exec-identity-check.mjs`. If the
  program runs, neutralize it the same way as filter drivers.
- `plan-sync-base-check.mjs` also gains a local merge driver, a local `commit.gpgSign` with a
  marker `gpg.program`, and a driver set through a local `include.path`: no marker after the merge.

### D. Portal (leads 8, 13, 14)

| Lead | Invariant | Change | Regression test |
| --- | --- | --- | --- |
| 14 (D1) | Portal pages refuse to render in a frame | `send()` in `scripts/cli/portal-routes-http.mjs` sets `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on HTML responses | `scripts/test/portal-pages-check.mjs` asserts both headers on `/agents` |
| 8 (D2) | A package link is `http:` or `https:` | `normalizePackage` in `scripts/cli/package-catalog.mjs` drops `urls` entries with any other scheme; `portal/config/elements/config-item.js` sets `href` only for those schemes | `scripts/test/package-catalog-check.mjs`: a `javascript:` url is dropped; `scripts/test/portal-ui/package-sources.spec.mjs`: no anchor with a non-http(s) `href` |
| 13 (D1) | No route with side effects answers GET | Remove the `/api/insights-llm` route from `scripts/cli/portal-routes-telemetry.mjs` and `loadInsightsLlm` from `scripts/cli/telemetry.mjs`; no portal client calls it. A later caller adds it back as a POST route, which the Origin and token guards cover | `scripts/test/portal-pages-check.mjs`: GET `/api/insights-llm` returns 404 and spawns nothing |

### E. Development-mode app root (lead 1)

Invariant: an agent's Write or Edit alone cannot change the permission policy or the code that
installed hooks load. A change takes effect only through a step that prompts the developer.

Two parts:

1. **E1. Validate `temporaryLocations`** in the three hooks that read it
   (`globals/harnesses/claude/hooks/repo-write-scope.mjs` and both copies of
   `protected-branch-push.mjs`): refuse an entry that is the home folder, an ancestor of it, or `/`,
   and expand `~` and `~/` the same way in all three. This closes the cheapest escalation on its
   own.
2. **E2. Stop trusting the live checkout.** `recordAppRoot` in `scripts/cli/state-paths.mjs` also
   copies `agent-permissions.json` and the modules hooks import (today `modules/retention/`) under
   the state root, so every caller writes the snapshot: `ensureInitialized` (`roborepo init`,
   `roborepo web`), the preset bundle apply, and `renderPermissionsToHome` (update, package enable
   and disable, config changes). `refreshAppRootRecord`, which `scripts/cli/main.mjs` runs on every
   CLI call, must never refresh the snapshot: an allowed command would otherwise copy an agent's
   edits in with no prompt. Uninstall removes the snapshot folder (`remove_runtime_state` in
   `scripts/install/uninstall-lib.sh`, and `OWNED_STATE_ENTRIES` in
   `scripts/test/managed-uninstall-check.mjs`). The five hooks that read `app-root.json` today
   (`repo-write-scope.mjs`, both copies of `protected-branch-push.mjs`, Codex
   `permission-check.mjs`, and `prune-side-session-notes.mjs`) read only that copy. They stop
   reading policy or code from every other source they try today: `REPO_ROOT`, the `appRoot` in
   `app-root.json`, the `repo` in `install-state.json`, and the folder the hook file sits in. A
   policy or hook-module edit in the development checkout applies after the next of those steps,
   usually `roborepo update`.

Regression tests: `repo-write-scope-check.mjs` and `protected-branch-push-check.mjs` with a `~/`
entry ask (today they allow). For part 2, a new `scripts/test/hook-policy-snapshot-check.mjs` edits
the recorded checkout's manifest and asserts the hook's decision does not change until the snapshot
is refreshed. A second case edits `modules/retention/index.mjs` in the recorded checkout and asserts
`prune-side-session-notes.mjs` runs the snapshot copy.

### F. Package activation (lead 7)

Invariant: only a package the developer did not fetch from elsewhere can be on by default: bundled
packages and packages in the Local workspace source (type `path` with `workspace: true` in
`scripts/cli/package-sources.mjs`, which `roborepo package dev create --default-enabled=true
--workspace` writes). A package from an added source is active only after `roborepo package enable`
or a portal switch. (Confirmed by the user; see the Decision Log.)

- `selectedRootIds` in `scripts/cli/package-state.mjs` honors `defaultEnabled` only for packages
  whose source is built in or the Local workspace source.
- The install preview (`contentsSummary` in `scripts/cli/package-source-git.mjs`) shows
  `defaultEnabled` and `presentation.visibility` when a third-party manifest sets them, with a note
  that RoboRepo ignores the first.

Regression tests:

- `scripts/test/package-default-enabled-check.mjs` gains a catalog entry from an added source with
  `defaultEnabled: true`: it is not in `effectiveEnabledIds` with an empty registry. Its existing
  fixtures carry no source; decide how such an entry counts (built in, matching today's bundled
  packages, is the likely answer) and keep them passing. A workspace-source entry with
  `defaultEnabled: true` stays on.
- `scripts/test/package-source-git-check.mjs` asserts the install preview from `contentsSummary`
  shows both fields.

### Lower priority: hardening from the audit report

These are not confirmed leads. Do them after A–F if time allows; each names the check it extends.

- Portal: refuse an `Origin` whose port is not the portal's; refuse a request with no `Host`
  (`scripts/test/portal-pages-check.mjs`).
- `setCommandBucket` in `scripts/cli/config-mutate.mjs`: refuse `*` and tokens with characters
  that break TOML (`scripts/test/agent-permission-defaults-check.mjs`).
- Create the telemetry spool and collector folders `0700` and files `0600`, as
  `scripts/cli/write-log.mjs` does (`scripts/test/telemetry-capture-signals-check.mjs`).
- Add `--end-of-options` before config-derived revs in `modules/developer-runtime/git.mjs`
  (`scripts/test/git-exec-identity-check.mjs`).

## Related plans

| Plan | Lifecycle | Relationship | What it means here |
| --- | --- | --- | --- |
| Audit the three areas the first security audit skipped (`x29i67oz`) | backlog | Unlanded, separate scope | Non-goal here; no shared files |
| Audit Every Third-Party Package Before It Installs or Updates (`4qzo8h0s`) | backlog; its dependency Package Management Part 04 (`jdsobwn`) has completed | Unlanded, adjacent | Its reviewer runs before install; group F changes what an installed package may do. Whichever lands second keeps both the preview fields and the review step |
| Audit Global Agent Permissions Management (`permva27`) | backlog | Unlanded, adjacent | It may redesign how permissions are presented; group B only moves commands between buckets and adds a check, which a redesign would carry over |
| Git Exec Consolidation (`git-exec-consolidation`) | backlog | Unlanded, overlapping (plan-vs-plan) | Both migrate Git callers onto the hardened Git runner. This plan takes `plan-git.mjs` and the `telemetry-capture.mjs` calls; that plan should drop the `telemetry-capture.mjs` calls when it is promoted (`plan-git.mjs` is not in its list) |
| Approval Survives Clean Merges of the Base Branch (`d9ywaa8d`) | review, PR #126 open | Unlanded, shared function | Its `review-freshness.mjs` and `review-gates.mjs` call `git()` from `plan-git.mjs`, including a merge-tree replay. C1 moves that function onto the hardened Git runner and C2 neutralizes repository-local program keys, so whichever lands second reruns PR #126's freshness tests |
| Make the Tokens Page Lead With What to Change (`5c9yallm`) | active | Unlanded, same file | It edits token counting in `telemetry-capture.mjs`; group C edits only that file's Git calls. Expect a textual merge, not a behavior conflict |

## Implementation plan

Order: high-reach fixes first (A1, A2, E1, B, C1, C2, F), then the medium-reach portal fixes (D1),
then the low-reach ones (A3, A4, D2). E2 comes last although lead 1 is high reach: E1 already
closes its cheapest path, and E2 is the largest change and alters how RoboRepo itself is
developed. Implementation may reorder within a tier.

- [x] A1: `minimize-bash-output.mjs` (Claude and Codex) rewrites only when one of today's build,
      lint or typecheck forms sits at the program position (list under group A), and its shared
      `allow()` helper emits nothing when `dangerouslyDisableSandbox` is true, for rewrites and the
      known-safe branch alike. Extend `scripts/test/minimize-bash-output-check.mjs` with the four
      lead-4 commands, and `pnpm build` and `git status` with `dangerouslyDisableSandbox: true` (no
      `allow`), and `pnpm build`, `npm run lint`, `yarn typecheck`, `next build`, `npx tsc --noEmit`
      (still rewritten)
- [x] A2: both `protected-branch-push.mjs` copies return `ask` for `--receive-pack`, `--exec`, and
      their `=` forms. Extend `scripts/test/protected-branch-push-check.mjs` with
      the three lead-11 forms and a plain feature push that stays `allow`; make Codex
      `permission-check.mjs` consult the guard for `push-code` in either bucket, and assert in
      `scripts/test/codex-command-permission-check.mjs` that it answers `deny` for the three forms
      with and without the agent identity installed
- [x] E1: the three hooks that read `temporaryLocations` refuse the home folder, its ancestors and
      `/`, and expand `~` the same way; extend `repo-write-scope-check.mjs` and
      `protected-branch-push-check.mjs`
- [x] B: narrow `inspect-install` to read-only leaves; move `plans validate` and `plans repair` to
      `plan-store-commands`; add `ask` rules for `telemetry disable`, `telemetry purge`,
      `git worktrees discard`; settle `plans stop-servers` (assert in
      `scripts/test/plan-suite-commands-check.mjs`, or move it to `ask` and assert that in
      `scripts/test/agent-permission-defaults-check.mjs`); add the
      allow-vs-excluded check to `scripts/test/agent-permission-defaults-check.mjs`
- [x] C1: move `plan-git.mjs` `git()` (60-second timeout) and the two `telemetry-capture.mjs` Git
      calls (1.5-second default) onto `runGitProcessSync`, with `keepAgentGitConfig: true` for merge
      and commit (through a new options parameter) and `git()`'s return shape unchanged;
      `plan-sync-base-check.mjs` and `telemetry-capture-signals-check.mjs` still pass
- [x] C2: neutralize every program-running key from local or worktree config in the setup both
      Git runners share; add the lead-9, lead-2 and lead-10 fixtures, the signed-commit fixture, and
      the merge-driver, `commit.gpgSign` and `include.path` fixtures to
      `scripts/test/git-exec-identity-check.mjs`, `scripts/test/plan-sync-base-check.mjs` and
      `scripts/test/telemetry-capture-signals-check.mjs`
- [x] F: `selectedRootIds` honors `defaultEnabled` only for built-in and Local workspace sources;
      the install preview shows `defaultEnabled` and `presentation.visibility`; extend
      `scripts/test/package-default-enabled-check.mjs` and
      `scripts/test/package-source-git-check.mjs`
- [x] D1: framing headers in `portal-routes-http.mjs` and removal of `/api/insights-llm`; extend
      `portal-pages-check.mjs`
- [x] A3: `SAFE_PREFIXES` and `READ_ONLY_FILTERS` in the Claude `minimize-bash-output.mjs` lose
      `git branch` and `git mv` and refuse the lead-5 output and script-path forms; extend
      `scripts/test/minimize-bash-output-check.mjs`,
      including the dropped `node scripts/cli/main.mjs` prefix
- [x] A4: `repo-write-scope.mjs` treats a repository root at or above `os.homedir()` as no
      repository and defers for harness homes, `~/.ssh`, `.git/`, `.claude/settings*.json`,
      `.mcp.json`. Extend `scripts/test/repo-write-scope-check.mjs`
- [x] D2: the http(s) allowlist in `package-catalog.mjs` and `config-item.js`; extend
      `package-catalog-check.mjs` and `portal-ui/package-sources.spec.mjs`
- [x] E2: `recordAppRoot` (never `refreshAppRootRecord`) also snapshots `agent-permissions.json` and
      hook-loaded modules under the state root; the five hooks that read `app-root.json` read only
      the snapshot, dropping every other source named under group E; add the new
      `scripts/test/hook-policy-snapshot-check.mjs` (with a fresh-setup case: setup alone leaves a
      snapshot the hooks can read) and register it in the `ci` group of
      `scripts/test/check-groups.json`; move the checks that point hooks at a manifest through
      `REPO_ROOT` to a snapshot fixture: `codex-command-permission-check.mjs`,
      `repo-write-scope-check.mjs`, `protected-branch-push-check.mjs`,
      `shared-target-rows-check.mjs`, `temporary-locations-check.mjs`; update
      `local/skills/roborepo-development/SKILL.md`; remove the snapshot on uninstall and add it to
      `OWNED_STATE_ENTRIES` so `scripts/test/managed-uninstall-check.mjs` passes
- [x] Documentation updates listed under Documentation impact;
      `scripts/test/docs-reference-check.mjs` and `scripts/test/markdown-render-check.mjs` pass
- [x] Lower-priority hardening items, each with the check it names
- [x] Confirm each lead in the Validation list is encoded by one of the regression tests above, and
      record the results; the scratch fixtures may be gone by then

- [x] Q5 (D): the snapshot records the policy it applied; the push guard asks before
      `roborepo update` while the application folder's policy differs; `apply-roborepo-update`
      behavior with `allowGuardedByHook` (Gemini keeps `ask`); re-render the generated permission
      files; extend `hook-policy-snapshot-check.mjs` and `agent-permission-defaults-check.mjs`

Results, recorded 2026-12-05 at `a8e1c2ef`. Each test below passes on the branch and fails when run
against `main`'s source (the branch's `scripts/test` over `origin/main`'s code, in a throwaway copy):

| Leads | Regression test | First failing assertion on `main` |
| --- | --- | --- |
| 4, 5 | `minimize-bash-output-check.mjs` | "Claude does not approve: git log \| sort -o F" |
| 11 | `protected-branch-push-check.mjs` | "git push --receive-pack=./probe.sh origin feat" |
| 11 (Codex) | `codex-command-permission-check.mjs` | "without the agent identity: git push --receive-pack=./probe.sh origin feature" |
| 12, 1 (temp entries) | `repo-write-scope-check.mjs` | fails; on `main` the hook does not read the snapshot fixture, so the first failure is a fixture one |
| 2, 3 | `agent-permission-defaults-check.mjs` | fails at import: `main` does not export the sandbox exclusion list |
| 9, signed commit | `git-exec-identity-check.mjs` | "status runs no filter, fsmonitor, included or worktree-config program" |
| 2 | `plan-sync-base-check.mjs` | the no-marker assertion after the sync |
| 10 | `telemetry-capture-signals-check.mjs` | "capture ran no program from the repository's config" |
| 7 | `package-default-enabled-check.mjs`, `package-source-git-check.mjs` | import of `isDefaultEnabled`; the install preview's "manifest asks for" line |
| 13, 14 | `portal-pages-check.mjs` | "a portal page refuses to render in a frame" |
| 8 | `package-catalog-check.mjs`, `portal-ui/package-sources.spec.mjs` | passes on the branch; not run against `main` |
| 1 | `hook-policy-snapshot-check.mjs` | "writeScope reads the hook-snapshot folder" |

## Validation

- Each regression test named above fails on `main` before its fix and passes on the branch. The
  exceptions are confirming checks: C1 (a refactor; C2's lead-2 and lead-10 fixtures cover it), the
  `plans stop-servers` assertion, and the signed-commit fixture. (The
  lead fixtures for 1, 3, 4, 5, 11 and 12 reproduced at `4ce6f688`; the rest at `7f97d8eb`, with
  their source unchanged since.)
- `npm test` and `npm run check` (`scripts/test/ci.sh`) pass (the change touches hooks, permission
  manifests and generated settings, so the full gate applies).
- The regression tests, which encode the lead fixtures, show on the branch: no `allow` for any
  lead-4, 5, 11 or 12 payload; no marker for leads 1, 2, 9, 10; lead 3's apply prompts; lead 7's
  rules do not render; lead 8's `javascript:` url is dropped and renders no anchor; `/agents`
  carries the framing headers; GET `/api/insights-llm` spawns nothing.
- Ordinary work keeps working without new prompts: `pnpm build`, `npx tsc --noEmit`, a plain
  feature-branch push, in-repo edits, `roborepo plans sync-base` in a real plan worktree, Runtime
  dirty state for a repo without filters.

## Risks

- C2 adds a `git config` listing to the hardened runner. Uncached, every Runtime polling read
  would run two Git processes under the 1.5-second timeout; the per-repository cache keeps that to
  one listing per config change.
- C1 changes the runner behind `sync-base`'s merge and commit. Without `keepAgentGitConfig: true`
  those commits would be authored as the developer instead of the agent identity.
- E2 removes the hooks' fallbacks. If any step that records the app root forgot to write the
  snapshot, Codex `permission-check.mjs` would deny every shell command ("manifest not found") and
  `repo-write-scope.mjs` would stop deciding; the fresh-setup case guards this.
- A1 keeps every build, lint and typecheck form rewritten today, but only at the program
  position. A command that runs a build through a wrapper (`env X=1 pnpm build`, `time pnpm build`)
  no longer gets the rewrite and goes through the usual permission flow.
- Tightening hook allows can add prompts for commands people run often. The Validation list names
  the common ones to keep prompt-free.
- Neutralizing filters can misreport dirty state, or break a `sync-base` merge, in a repository
  whose filter driver is defined only in its local config. Such a repository is rare (Git LFS
  configures its driver globally); the Decision Log records why this was accepted.
- The hardened Git runner adds `--no-optional-locks` to plan-suite and telemetry Git calls;
  status reads
  then skip refreshing the index, which can make the next one slower.
- Moving hooks to a snapshot (E2) means a manifest edit in the development checkout no longer takes
  effect until `roborepo update`, which changes the development loop for RoboRepo itself.

## Open questions

None blocks implementation. The person checks are recorded under Reach, from the
person checks. Three things stay unchecked and do not change the fixes:

- Lead 11 was not watched in a live session; its reach is inferred from lead 4, which uses the same
  path (a sandbox-excluded command plus a hook `allow`).
- The browser checks ran in the desktop app's built-in browser, not the developer's own Chrome.
- Whether `gpg.program` runs during RoboRepo's `git log` reads: settled, it does (see the Decision
  Log), and the runner now prevents it.

Validation passes 1 and 2 raised four decisions (Q1 to Q4). The user answered all four on
2026-12-06; the answers are in the Decision Log.

Q5, raised at the handoff's base merge (`main` allowed `roborepo update` with no prompt), was
answered by the user on 2026-12-06; the answer is in the Decision Log.

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: the install section already says "Installing never
  enables"; add that a package's own `defaultEnabled` is ignored for added sources. The
  `package dev create` row's `--default-enabled` flag keeps working for workspace packages; say so
  there.
- `manifests/inventory/agent-permissions.json`: update the `inspect-install` `description`, which
  says none of its commands mutate config, to match the narrowed list.
- `docs/user/reference/config-control-panel.md` and `docs/internal/config-panel-internals.md`:
  they describe `plan-store-commands` and `plan-lifecycle`; add `plans validate` and
  `plans repair` to the first, and update `plans stop-servers` if B moves it.
- `docs/internal/telemetry-internals.md` and `docs/internal/portal-architecture.md`: remove the
  mentions of `/api/insights-llm` and `loadInsightsLlm` (D1).
- `docs/internal/root-domains.md`: it says installed hooks find their manifest through
  `app-root.json`; describe the snapshot instead and add its folder to the state-root tree (E2).
- `docs/internal/hooks-internals.md`: it says the generic `git push` `ask` rule hands off to
  `protected-branch-push.mjs`; say the guard runs for `push-code` in either bucket (A2).
- `local/skills/roborepo-development/SKILL.md`, the repo-local guidance for developing RoboRepo
  itself, must say that edits to `agent-permissions.json` and hook-loaded modules apply after
  `roborepo update` (E2).

- Q5 (D): `docs/internal/root-domains.md`, `docs/internal/config-panel-internals.md`,
  `docs/user/reference/config-control-panel.md` and `local/skills/roborepo-development/SKILL.md`
  describe the applied-policy record and when `roborepo update` prompts.

## Decision Log

- 2026-12-05 — **Hooks trust a copy, not the development checkout (E2).** The user chose this over
  prompting on writes to the manifest and hook-loaded modules. Prompting would fire on ordinary
  RoboRepo development, and sandboxed Bash writes inside the checkout would bypass it. Cost: those
  edits apply only after `roborepo update`.
- 2026-12-05 — **Neutralize only repository-local filter drivers (C).** The user chose this over
  refusing to scan or merge when a repository defines local filter drivers. Global drivers such as
  Git LFS keep working. Cost: a repository whose real filter lives only in local config shows wrong
  dirty state and merges unfiltered.
- 2026-12-05 — **The same rule covers every program-running key (C, at promotion).** Review found
  that merge drivers, diff textconv and external diff, and commit signing also run programs from a
  repository's config, and that `--local` misses included files and `config.worktree`. Group C
  applies the user's choice above to all of them, read with `--show-scope --includes`. Cost: the
  same as above, for each of those keys.
- 2026-12-05 — **Local workspace packages keep `defaultEnabled` (F).** The user chose this over
  requiring an explicit enable for every non-bundled package. The developer writes workspace
  packages, and `roborepo package dev create --default-enabled=true --workspace` stays working.
  Only packages from added sources ignore their own `defaultEnabled`.
- 2026-12-05 — **`plans stop-servers` stays in `allow` (B, agent).** It resolves the plan to its
  linked worktree and signals only listeners whose working directory's Git top level is that
  worktree. `plan-suite-commands-check.mjs` already asserts that a listener in the primary checkout
  and one in a worktree nested inside it keep running, so no assertion was added. Alternative: move
  it to `ask`, which would add a prompt to every `/plan-close` for no gain.
- 2026-12-05 — **The three `ask` commands get their own behavior, `discard-local-data` (B, agent).**
  Alternative: add them to `mutate-harness-config`. They erase data or remove a worktree, which is
  not a config change, and a separate row lets a person set them apart on the Permissions tab.
- 2026-12-05 — **`inspect-install` lists five read-only commands (B, agent):** `telemetry status`,
  `telemetry report`, `telemetry oracle`, `git inventory`, `git worktrees archives`. Left out after
  reading the handlers: `git remote-sync-check` (fetches, can push, writes a file) and
  `telemetry export`, `mark` and `experiment` (write). Cost: `roborepo telemetry mark`, which the
  telemetry-marker skill runs, now prompts in Claude; it is sandbox-excluded, so the plan's rule
  for a command that mutates outside the sandbox applies to it.
- 2026-12-05 — **How each program-running key is neutralized (C2, agent).** Filters: an empty
  command plus `required=false` in place of the plan's `cat`, because an empty command spawns
  nothing and `required` would otherwise fail the read. Merge drivers: `git merge-file`, Git's own
  three-way text merge. Diff helpers: `--no-ext-diff --no-textconv` on `diff`, `log`, `show`,
  `diff-tree`, `diff-index`, `diff-files`, and `--no-textconv` on `blame`, only when a local key
  exists. Signing: any local signing key switches `commit`, `tag` and `push` signing,
  `log.showSignature` and `merge.verifySignatures` off, since a local `gpg.program` cannot be unset.
  The overrides travel as `GIT_CONFIG_KEY_n` pairs, which carry a driver name holding `=`. A
  repository whose local config includes other files is listed on every call, because an included
  file can change without the including file's timestamp moving. A listing that fails refuses the
  Git call.
- 2026-12-05 — **`gpg.program` does run on a plain `git log` (C, agent finding).** With
  `log.showSignature` set and a signed commit, Git ran the local `gpg.program`; this settles the
  third open question. The runner now turns signature display off whenever a signing key is local.
- 2026-12-05 — **The snapshot is `<stateRoot>/hook-snapshot`, laid out like the app folder (E2,
  agent).** `scripts/cli/hook-snapshot.mjs` owns the list of what it holds. `app-root.json` is
  still written, though no hook reads it now; removing the record is left out as unrelated cleanup.
- 2026-12-05 — **A4's guards apply to writes only (agent).** A Read of `.git/config` or
  `.claude/settings.json` inside the checkout keeps its allow: deferring reads would add a prompt
  to routine inspection and protects nothing. Alternative: defer both.
- 2026-12-05 — **The Codex minimizer also refuses `with_escalated_permissions` and
  `sandbox_permissions: "require_escalated"` (A1, agent).** These are the Codex tool-input forms of
  asking to leave the sandbox as this agent knows them; they were not verified against the Codex
  wire schema, and an unrecognized field only ever withholds an allow.
- 2026-12-05 — **Lower-priority hardening (agent).** All four items are done. Node's HTTP server
  already answers 400 to an HTTP/1.1 request with no `Host`; the portal's own check covers
  HTTP/1.0. `setCommandBucket` also refuses a single quote and control characters.
- 2026-12-05 — **`plan-lifecycle-transitions-check.mjs` finds its stubbed Git subcommand by name
  (C1, agent).** The test from Approval Survives Clean Merges (`d9ywaa8d`) matched `args[2]`, which
  moved when `git()` went onto the hardened runner.
- 2026-12-06 — **Q1, user decision: the push guard asks when the repository's own config names a
  transport program.** Chosen over leaving it, and over denying agent writes to `.git/config`
  (which `git push -u` and `git remote add` need). Cost: a repository that sets such a key locally
  on purpose prompts on every agent push. Implemented in 957d5631.
- 2026-12-06 — **Q2, user decision: accept that a development install runs the CLI from the
  checkout, and document it.** Chosen over running the CLI from a snapshot (every CLI edit would
  need `roborepo update`) and over prompting for `roborepo plans` in development mode. The limit is
  described in `docs/internal/root-domains.md`; closing it is separate work.
- 2026-12-06 — **Q3, user decision: RoboRepo's own transfers refuse a local repository.** A fetch,
  pull, push or `ls-remote` whose remote resolves to a local path or `file:` URL is refused, since
  the receiving repository's hooks would run. Chosen over disarming the receiving side for local
  URLs. Cost: a repository whose `origin` is a local bare repository cannot use the plan store or
  the delivery commands. Checks set `ROBOREPO_ALLOW_LOCAL_GIT_REMOTES=1`. Implemented in 957d5631.
- 2026-12-06 — **Q4, user decision: accept the gap between listing a repository's config and
  running Git, and document it.** Chosen over running Git against a private copy of the config.
  The limit is described in `git-exec.mjs` and `docs/internal/developer-runtime-internals.md`.
- 2026-12-06 — **Nested repositories are read by their recorded commit only (C, agent).** The
  runner passes `--ignore-submodules=dirty` on `status` and the diff family, as a command-line
  flag because a `submodule.<name>.ignore` in `.gitmodules` outranks config. A moved submodule
  pointer still shows as a change; an edit inside a submodule's working tree does not. The first
  attempt, `diff.ignoreSubmodules=all`, hid pointer changes too and was replaced.

- 2026-12-06 — **Q5, user decision: agents run `roborepo update` without a prompt unless it
  would apply a permission policy nobody approved (option D).** `main` (`6d5608c7`) allowed
  `roborepo update` so a merged-PR skill can bring the install up to date after every merge. The
  user turned down restoring the prompt (A: friction on every merge), keeping the allow as is (B:
  an agent could edit the manifest and apply it), and splitting the snapshot refresh out of update
  (C: update would no longer bring the install fully up to date), and asked for the check to sit
  where the change is applied. The snapshot records a digest of every policy file it applied; the
  push guard asks before `roborepo update` (Codex: refuses) while the application folder's files
  differ. Cost: one prompt after a merge that changes the policy; Codex users run that update
  themselves; the check and the copy are two steps a background process can race, as accepted for
  Q4. Implemented in eee5bda0.
- 2026-12-06 — **What D counts as the policy (agent).** The manifest and hook-loaded modules (the
  snapshot entries), plus the source of the hooks that decide permissions:
  `globals/system/hooks`, `globals/system/git-hooks`, `globals/harnesses/claude/hooks`,
  `globals/harnesses/codex/hooks`. `roborepo update` installs those hooks, so an edit to one would
  otherwise change hook decisions unprompted. Package hooks (`skill-visibility`, `usage-statusline`)
  are left out: they decide no permission. Alternative: the snapshot entries only, which leaves the
  hooks' own source open.
- 2026-12-06 — **`roborepo update` gets its own behavior, `apply-roborepo-update`, flagged
  `allowGuardedByHook` (agent).** `main` had put it in `plan-store-commands`, which the sandbox
  check treats as reviewed, so the check passed unseen. A flag on its own behavior lets the Gemini
  render keep `ask` (Gemini runs no hook) and lets `agent-permission-defaults-check.mjs` require
  that every allowed policy-applying command is one the hook gates. The hook finds the application
  folder in the snapshot's own record, not `app-root.json`, which hooks must not read.

- **2026-12-07, review: the EnterWorktree trust hook from `main` loads from the hook snapshot (user).**
  `main` added `worktree-entry-trust.mjs`, a PermissionRequest hook that answers `allow`, loading
  `worktreeEntryDecision` through the recorded app root. Options were: snapshot the module and its
  import closure, a self-contained hook, or accepting it next to Q2. The user chose the snapshot.
  `modules/repositories`, `modules/plan-suite`, `modules/forge`, `scripts/cli/markdown-render.mjs`
  and `manifests/platform/plan-lifecycle.json` join HOOK_SNAPSHOT_ENTRIES and so POLICY_ENTRIES:
  an agent's `roborepo update` now prompts after a merge that changes them.
- **2026-12-07, review: `allowGuardedByHook` after Gemini's retirement (agent).** `main` retired the
  Gemini harness, so the flag no longer changes any render; `agent-permission-defaults-check.mjs`
  still uses it to require that every allowed policy-applying command is one the push guard gates.
- **2026-12-07, review: the applied-policy record follows PATH's `roborepo` (user).** Moving the
  record on every CLI run (7453ea0f) let a run from a worktree point the push guard at that worktree;
  moving it only once its folder is gone missed Node upgrades under version managers that keep the
  old folder. A CLI run now moves the record when it runs from the folder the `roborepo` on PATH
  resolves to, or when the recorded folder is gone. Rejected: the guard resolving PATH itself (the
  hook's PATH can differ from the agent's shell), and moving on every run.

## Not tested

- [x] A browser refuses to render a portal page in a frame. — Verified by agent 2026-12-05 at
      a8e1c2ef: in the desktop app's built-in browser on the worktree portal, a script added an
      iframe of `/agents` to the `/agents` page → the frame stayed empty and the console logged
      "Framing 'http://127.0.0.1:4319/' violates the following Content Security Policy directive:
      "frame-ancestors 'none'"".
- [x] Each regression test fails on `main` before its fix. — Verified by agent 2026-12-05 at
      a8e1c2ef: ran the branch's tests over `origin/main`'s source in a throwaway copy → all 12
      test files failed (table under Implementation plan).
- [x] After `roborepo update`, a live Default-mode Claude Code session prompts for
      `gh help "pnpm build"` (before this change it ran with no prompt) and still runs `pnpm build`
      in a project that has that script with no prompt. Steps: run `roborepo update`, start a new
      Claude Code session in any repo with a `build` script, ask it to run each command. Expected:
      a permission prompt for the first, none for the second. Needs a person: only the developer
      at the keyboard sees whether the harness, a third-party system the agent cannot observe from
      inside its own session, showed a prompt. — Run by the user 2026-12-07 at 408ec40a: `roborepo update`
      from this branch, then a new Default-mode desktop session in the primary checkout ran both
      commands → its transcript's `permissionDecision` records `gh help "pnpm build"` as a prompt the
      user answered (`user_temporary`, `bashMiss:no-rule-match`) and `pnpm build` as accepted by a
      hook with no prompt.
- [x] In the same session, `roborepo git worktrees discard <a throwaway worktree> --scope all`
      shows a permission prompt, and `roborepo telemetry status` runs with none. Expected: a prompt
      for the first, none for the second. Needs a person: only the developer sees whether the
      harness, a third-party system the agent cannot observe, showed a prompt. — Run by the user
      2026-12-07 at 408ec40a: same session, `roborepo git worktrees discard /tmp/nonexistent-wt
      --scope all` and `roborepo telemetry status` → the transcript records the first as a prompt the
      user answered (`user_temporary`, `rule:userSettings`) and the second as accepted by config with
      no prompt.
- [x] After this merges and `roborepo update` has run on the developer's machine, a Codex session
      runs `git status` without the denial "manifest not found". Steps: merge, pull `main`, run
      `roborepo update`, start Codex, ask it to run `git status`. Expected: the command runs. Needs
      a person: it uses the developer's real harness homes and Codex account, which an agent must
      not use, and `roborepo update` is an action the permission rules reserve to the developer.
      — Verified by agent 2026-12-07 at 408ec40a, at the user's request ("cant you check it?"),
      after the user ran `roborepo update` from this branch: the installed
      `~/.codex/hooks/permission-check.mjs` given a `git status` payload → `allow`, read from the
      snapshot; `codex exec` asked to run `git status` in the primary checkout → it ran and printed
      "On branch main", with no "manifest not found".
- [x] After this merges and `roborepo update` has run once in your own terminal, an agent's
      `roborepo update` in a live Claude Code session runs with no prompt; after you change one
      word in a `description` in `manifests/inventory/agent-permissions.json` in the primary
      checkout, the agent's next `roborepo update` shows a prompt that names that file. Revert the
      edit afterwards. Expected: no prompt, then a prompt. Needs a person: only the developer sees
      whether the harness, a third-party system the agent cannot observe from inside its own
      session, showed a prompt. — Run by the user 2026-12-07 at 408ec40a, before merge, with
      `roborepo` pointed at this branch's worktree (so the worktree held the edit instead of the
      primary checkout): the user ran `roborepo update`; the live session's `roborepo update` →
      transcript `permissionDecision` accept by the `userSettings` rule, no prompt; the agent changed
      one word in the `apply-roborepo-update` description; the installed push guard returned `ask`
      naming `manifests/inventory/agent-permissions.json`; the session's next `roborepo update` →
      rejected at the prompt by the user; the edit was reverted and the guard defers again.
- [x] The two lead-8 tests fail on `main`. — Verified by agent 2026-12-05 at a0f58b08: ran both over
      `origin/main`'s source in a throwaway copy → `package-catalog-check.mjs` fails at the import
      of `webLinks`; the portal UI spec fails with the link's `href` received as
      `javascript:document.title='ran'`.
- [x] The full portal UI suite passes. — Verified by agent 2026-12-05 at a8e1c2ef:
      `npm run test:portal-ui` → 312 passed, 12 failed; the 12 (`branch-protection`, one
      `agent-identity`) fail only because the agent shell's `GH_CONFIG_DIR` reaches the fake `gh`,
      and `env -u GH_CONFIG_DIR -u GH_TOKEN -u GITHUB_TOKEN -u GH_HOST node
      scripts/test/portal-ui/run.mjs branch-protection agent-identity` → 40 passed.

## Review

### Findings
- [x] A3: quoting defeats the read-only argument checks (`git diff "--output=F"`, `sort \-o F`) — fixed (a0f58b08): the checks read the words the shell would pass, and a variable or glob is not approved
- [x] A4: the guards are case-sensitive on a case-insensitive volume (`.GIT/config`) — fixed (a0f58b08)
- [x] C: transport programs from local config run on fetch and push (`remote.<name>.uploadpack`, `receivepack`, `core.sshCommand`, `core.gitProxy`, `protocol.ext.allow`, credential helpers) — fixed (a0f58b08). `url.<base>.insteadOf` is left alone: it redirects a transfer and runs no program, and the remote URL it rewrites is itself repository config
- [x] A2: a push is still verified when the repository's own config names the transport program — fixed (957d5631), by the user's decision on Q1
- [x] A2: a Git global option before `push` other than `-c` kept the verified allow (`--exec-path`, `--git-dir`) — fixed (a0f58b08)
- [x] E1: a wildcard or harness-home entry (`~/*`, `~/.ssh`) restored the escalation — fixed (a0f58b08)
- [x] E: the CLI that hooks and allowed commands run comes from the development checkout — accepted and documented (957d5631), by the user's decision on Q2
- [x] Validation: the lead-8 tests were not shown failing on `main` — fixed (a0f58b08), see Not tested
- [x] A3: a quoted program name (`sort'' -o F`) and brace words (`git diff {--output=F,HEAD}`) kept the allow — fixed (a433b067)
- [x] A2: `git push origin {--receive-pack=./p.sh,feat}` was verified — fixed (a433b067)
- [x] C: a nested repository recorded in the index ran its own filter on status and diff — fixed (a433b067): reads ignore submodules and nothing recurses into one
- [x] C: a local `core.alternateRefsCommand` ran on fetch and push — fixed (a433b067)
- [x] C: a local push URL or `insteadOf` sends RoboRepo's push to a local repository whose hooks run — fixed (957d5631), by the user's decision on Q3
- [x] E2: the snapshot copied a symlinked manifest or module as a link back into the checkout — fixed (a433b067)
- [x] C: listing a repository's config and running Git are two steps a background process can race — accepted and documented (957d5631), by the user's decision on Q4
- [x] A4: a dangling link (`notes.txt` to a not-yet-existing `.claude/settings.local.json`) was approved — fixed (a433b067)
- [x] C: a `.gitmodules` `ignore = none` brought a nested repository's filter back — fixed (957d5631)
- [x] C: `diff.ignoreSubmodules=all` hid submodule pointer changes from callers that decide "clean" — fixed (957d5631)
- [x] C: local `gpg.format`, `gpg.ssh.defaultKeyCommand` and `user.signingKey` were not treated as signing keys — fixed (957d5631)
- [x] C: the config cache stamped a `.git` folder Git itself skips — fixed (957d5631)
- [x] A3: a name that only starts with a listed program (`ls/../x`, `sort.exe`) kept the allow — fixed (957d5631)

- [x] C: a remote group in local config (`remotes.<name>`) made a fetch reach a local repository and run its upload program — fixed (2700f9a2)
- [x] Docs: `developer-runtime-internals.md` described the replaced submodule setting — fixed (2700f9a2)

- [x] C: a remote name Git resolves without `git remote` listing it (a rewrite rule, a folder, a legacy remote file) still reached a local repository — fixed (a1e89fb8)

- [x] D: the hook wiring update merges into each harness's settings (`hooks-claude.json`, `hooks-codex.json`) was not part of the checked policy, so an added hook entry installed unprompted — fixed (a22b6c3a)

- [x] D: the pre-rendered harness config the installer merges into each harness home (`generated/claude/settings.json`, the Codex config, hooks and rules, the Gemini policies) was not part of the checked policy — fixed (307690d8), with a check that every `generated/` file the install manifest copies is covered

- [x] Review: E2 — the EnterWorktree trust hook that arrived from `main` in 308d9482 (`worktree-entry-trust.mjs`) imports `modules/repositories/worktree-folder.mjs` from `REPO_ROOT`, `app-root.json`, `install-state.json` or its own folder, not the hook snapshot, and answers `allow`; the snapshot check's fixed hook list missed it — fixed in review (87494c12), by the user's decision: the hook imports from the snapshot, which now holds the module's import closure
- [x] Review: Q5 — `relocateAppliedPolicy` (7453ea0f) repoints the applied-policy record on every CLI run, so one run from another folder makes the push guard compare that folder and miss an edit in the install folder; relocate only when the recorded folder no longer exists — fixed in review (6c6d509b)
- [x] Review pass 2: Q5 — after 6c6d509b the record stayed on an old install folder that nvm, fnm or Volta keeps after a Node upgrade, so the next agent `roborepo update` applied the new folder's policy unprompted — fixed in review (7aa763ad), by the user's decision: the record also follows the folder PATH's `roborepo` resolves to
- [x] Review pass 2: `worktree-folder.mjs`'s header said a hook loads it from the app root — fixed in review (4e54b331)
- [x] Review pass 3: the relocation rule's comments claimed Volta, whose shim names no folder; npm's Windows shims were not followed; PATH was scanned on every CLI run — fixed in review (408ec40a)

### Verification
- Validation pass 1 at a8e1c2ef (fresh-context subagent): 3 blocking, 5 actionable, 2 notes. Six fixed in a0f58b08; two escalated. The notes (`pnpm build:prod` matched the build rule; a Git global option hid the subcommand from the diff-helper flags) are fixed in the same commit.
- CI at a8e1c2ef: failed on both legs in `test-cli.sh` at "codex hooks: permission-check decides exec_command's cmd" and "does not allow a chained command", which seeded the hook's manifest through `install-state.json`; fixed in a0f58b08.
- Validation pass 2 at a0f58b08 (fresh-context subagent): 6 blocking, 2 actionable, 2 notes. Six fixed in a433b067; two escalated. The notes (a `~/.roborepo/*` temporary-location entry survived the filter; two comments misstated the code) are fixed in the same commit.
- Checks at a433b067: `npm test` → 425 passed, 0 failed; 126 of 129 affected checks passed, and of the other three `claude-sandbox-enforcement-check.mjs` passed on a rerun (its first run hit the account's usage limit), `package-install-smoke.mjs` runs only through npm, and `package-catalog-check.mjs` reads the machine's real workspace packages.
- CodeRabbit review requested at a433b067: the command printed "review started", but CodeRabbit answered on the pull request that it was rate-limited, so no review ran.
- Validation pass 3 at a433b067 (fresh-context subagent): 2 blocking, 3 actionable, all fixed in 957d5631.

- CI at a433b067: failed on both legs in `hook-policy-snapshot-check.mjs` ("the snapshot holds no symbolic link"): on CI's Node 22, `fs.cpSync` did not follow a link nested in a copied folder. Fixed in 957d5631 with an explicit copy. CI at a0f58b08 had passed.
- Checks at 957d5631: every unit check (`node scripts/test/run-checks.mjs`) → 229 of 231 passed, and `npm test` → 425 passed, 0 failed. Of the two, `delivery-update-main-check.mjs` needed the local-remote allowance and passes with it in 957d5631; `package-catalog-check.mjs` reads the machine's real workspace packages.
- Validation pass 4 at 957d5631 (fresh-context subagent): 1 blocking, 1 actionable, 2 notes, all fixed in 2700f9a2: a remote group in local config fetched its members in child processes the runner's protections did not reach (a fetch of several remotes is now refused); the Runtime internals doc still named the replaced submodule setting; the push guard did not count a local `core.askPass`; an unknown remote name was reported as a local repository.
- Validation pass 5 at 2700f9a2 (fresh-context subagent): 1 blocking, 1 actionable, both fixed in a1e89fb8: the pass-through for an unlisted remote name added in 2700f9a2 let Git resolve that name to a local repository; the doc's guarantee was wrong for those inputs until the fix. The same commit covers a local push default, `fetch.all` and an abbreviated `--all`, which the pass listed outside its scope.
- Validation: clean on pass 6 at a1e89fb8 (fresh-context subagent): no blocking or actionable findings. Its one note (Git also tries `<name>.git` for an unlisted remote name) is fixed in f9eacd84, which no pass has revalidated.
- Handoff, base merge: `roborepo plans sync-base --base main` merged `6d5608c7` cleanly as 9324cd09 (local, not pushed). On the merged tree `node scripts/build/render-agent-permissions.mjs --check` fails with drift in the Claude, Gemini and Codex rule files, because `6d5608c7` changed the manifest without re-rendering; `main` has the same drift. Resolved in eee5bda0 by the user's answer to Q5: the render check passes and `bash scripts/doctor.sh --quiet` passes.
- Checks at eee5bda0: `node scripts/build/render-agent-permissions.mjs --check` current; `bash scripts/doctor.sh --quiet` passed; `npm test` → 425 passed, 0 failed.
- Validation pass 7 at eee5bda0 (fresh-context subagent): 1 actionable, fixed in a22b6c3a; no blocking. Notes: package hooks are outside the checked policy (an agent decision); every `roborepo` command now runs the push guard's full walk; the loose `roborepo … update` match can over-ask while the policy differs; the first agent update after this lands prompts once. f9eacd84 had no findings.
- Handoff, second base merge: `roborepo plans sync-base --base main` merged `89384654` (main's re-render of the permission files) and `b018e16e` as 81ff2a4f. Conflicts in the three generated permission files, resolved by re-rendering from the merged manifest, and in `scripts/cli/package-state.mjs`'s imports. Afterwards the package graph, lifecycle, default-enabled and git-source checks, the permission defaults and snapshot checks, and `doctor` passed.
- Validation pass 8 at 81ff2a4f (fresh-context subagent, the loop's last): 1 actionable, fixed in 307690d8; no blocking. It confirmed the base merge's resolution. The loop ended at its eight-pass cap; 307690d8 was not revalidated by a pass.
- Checks at 307690d8: the 46 unit checks that failed in a run overlapping the base merge all passed on the final tree (`package-catalog-check.mjs` with an isolated `ROBOREPO_STATE_ROOT` and `ROBOREPO_WORKSPACE_ROOT`, as it reads the machine's workspace packages).
- Handoff push at 307690d8; PR body updated. `roborepo delivery request-review` printed "CodeRabbit: review started", but CodeRabbit answered on the pull request that it was rate-limited, so no review ran.
- CI at 307690d8: failed on both legs in the npm install smoke check: `hook-snapshot/applied-policy.json` held the versioned npm install path, which the coupling scan allows only in state pointer files. Fixed in 7453ea0f: every CLI run moves the record with the install folder (keeping the approved digests), and the scan lists it as a pointer file; `npm run test:package-install` passes. This CI fix was not revalidated by a Validator pass.
- CI at 7453ea0f: passed on all three legs (macos-latest, ubuntu-latest, windows-installer).
- Review, base merge: `roborepo plans sync-base --base main` merged `ed8bc957` as 308d9482 (main retired the Gemini harness). Conflicts in `config-panel-internals.md`, `agent-permission-defaults-check.mjs`, and the deleted Gemini policy files, resolved by removing the branch's Gemini rules, assertions and prose; `generated/gemini/policies` left POLICY_ENTRIES in all three copies. Afterwards `render-agent-permissions.mjs --check`, `doctor`, and the permission-defaults, snapshot, retired-harness, harness-registry, worktree-entry-trust, delivery-worktree and worktree-folder checks passed.
- Review Validator pass at 308d9482 (fresh-context subagent): 2 blocking, 1 note. 307690d8 had no findings; the merge's hand resolution was confirmed against `git merge-tree`. Note: the Decision Log's `allowGuardedByHook` rationale cites the Gemini render, which the merge removed; the flag is now enforced only by `agent-permission-defaults-check.mjs`.
- Review fixes: 6c6d509b (record moves only once its folder is gone; the new case fails on 308d9482) and 87494c12 (the new edited-checkout case in `worktree-entry-trust-hook-check.mjs` fails on 6c6d509b). At 87494c12 the snapshot, trust-hook, permission-defaults, retention, Codex command, managed-uninstall, push-guard, write-scope, shared-target, temporary-locations, delivery-worktree and worktree-folder checks, `doctor` and `npm run check:prose` passed.
- Review request at 87494c12: `roborepo delivery request-review` printed "CodeRabbit: no answer within 60 s. Check the pull request".
- Review Validator pass 2 at 87494c12 (fresh-context subagent): 1 blocking (escalated, decided by the user, fixed in 7aa763ad), 1 actionable (fixed in 4e54b331). Note: POLICY_ENTRIES now holds `modules/repositories`, `modules/plan-suite` and `modules/forge`, so a merge that changes them makes the next agent `roborepo update` prompt (Codex: refuse).
- Checks at 7aa763ad: hook-policy-snapshot-check (its nvm-layout case fails on 87494c12), worktree-entry-trust-hook-check, protected-branch-push-check, managed-uninstall-check, agent-permission-defaults-check, `npm run check:prose` and `doctor` passed.
- Review Validator pass 3 at 7aa763ad (fresh-context subagent): no blocking; 2 actionable and 1 note, fixed in 408ec40a. Note, not fixed: the record follows the run's environment (`PATH`, `ROBOREPO_APP_ROOT`), so an unsandboxed `roborepo` run with a changed `PATH` can point the guard at another folder; in a development install such a run already executes checkout code (Q2).
- Review Validator pass 4 at 408ec40a (fresh-context subagent): clean; two optional notes (`roborepo.cmd` is also tried off Windows; the default PATH lookup has no direct test).
- Checks at 408ec40a: hook-policy-snapshot-check, protected-branch-push-check, managed-uninstall-check, worktree-entry-trust-hook-check and `doctor` passed.
- CI at 408ec40a: passed on all three legs (ubuntu-latest, macos-latest, windows-installer).
- CodeRabbit at 87494c12: answered "Review rate limited" again; no automated review ran.
- Review, second base merge: `roborepo plans sync-base --base main` merged `1033aef3` cleanly as 0ccf5881. Paths both sides changed: `modules/delivery/operations.mjs` and `delivery-operations-check.mjs`; a Validator pass scoped to them (fresh-context subagent) was clean. On 0ccf5881 the plan-suite-report, telemetry-synthetic-provider, hook-policy-snapshot, worktree-entry-trust-hook, agent-permission-defaults and protected-branch-push checks and `doctor` passed; `delivery-operations-check.mjs` failed once (its sandbox-wording assertion) and passed on ten reruns, cause not found.
- CI at 0ccf5881: passed on all three legs (ubuntu-latest, macos-latest, windows-installer).

### Result
- Status: complete
- Reviewed implementation commit: 0ccf5881c3ff5307d9b164f78620a3c715bf75cf
- Base commit: 1033aef3bc6351f5ca2a3cf25c556b1486e28df0
- Approval answer: the user chose "Approve 0ccf5881" in the /plan-review session on 2026-12-07, after the review packet for that commit.

### Approval
- Decision: approved
- Reviewed implementation commit: 0ccf5881c3ff5307d9b164f78620a3c715bf75cf
- Confirmed by: human

## Completion summary

RoboRepo's hooks and permission rules no longer let an agent approve its own way out of the
sandbox. Hook `allow` answers cover only the commands they were written for and never a call that
asks to leave the sandbox; `allow`-bucket rules cover only read-only or self-guarding commands;
RoboRepo's own Git calls run no program the inspected repository configures; installed hooks read
the permission manifest and their modules from a snapshot that only `roborepo update` refreshes,
and an agent's update prompts while the checkout's policy differs from the applied one; third-party
packages need an explicit enable; portal pages refuse framing, package links drop non-http(s)
URLs, and no GET route spends LLM quota. Landed in main through kirinmurphy/roborepo-alpha#127.

## Verification

- Landed: main 80f85424a14e07704d6f265816c0054ef606a2ae (squash of kirinmurphy/roborepo-alpha#127);
  its tree is identical to the approved commit 0ccf5881c3ff5307d9b164f78620a3c715bf75cf.
- Absorbing commit: 80f85424a14e07704d6f265816c0054ef606a2ae
- Approved commit: 0ccf5881c3ff5307d9b164f78620a3c715bf75cf (human); approval fresh, branch tip
  equals the approved commit, no authored commits after it.
- Gate: CI push run on main at 80f85424 passed on all three legs (check ubuntu-latest, check
  macos-latest, windows-installer). PR CI at 0ccf5881 had passed on the same three legs.
- Focused checks on main at 80f85424, 2026-12-07: hook-policy-snapshot, protected-branch-push,
  minimize-bash-output, agent-permission-defaults, repo-write-scope, codex-command-permission,
  portal-pages and package-default-enabled checks passed.
- Docs of record checked against main: `roborepo-cli.md` (`defaultEnabled` honored only for
  built-in and Local packages), `agent-permissions.json` `inspect-install` description,
  `config-control-panel.md` (`plans validate`, `plans repair` under `plan-store-commands`),
  `root-domains.md` (`hook-snapshot/` in the state tree), `hooks-internals.md` (guard runs for
  `push-code` in either bucket), `roborepo-development/SKILL.md` (edits apply after
  `roborepo update`); no `/api/insights-llm` or `loadInsightsLlm` outside the test that asserts
  the route is gone. `hook-policy-snapshot-check.mjs` is in the `ci` check group.
- Implementation review at close: no findings; the landed tree is the reviewed tree, whose last
  review Validator pass was clean.
- Not verified: lead 11 was not watched in a live session (reach inferred from lead 4); browser
  checks ran in the desktop app's built-in browser, not the developer's Chrome.
