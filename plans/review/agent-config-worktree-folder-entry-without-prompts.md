---
id: k3tgtn8s
next_action: "Owner approves PR #141 at 65d39f5f (the fix commits since 86ddd9ff) in /plan-review, merges it, runs `roborepo update` from main, reruns the Codex live check (interactive `codex` in the primary checkout runs `roborepo delivery worktree <probe>` and writes a file there, no prompt), then /plan-close."
blocked_by: []
depends_on: []
related: ["46qth5z8", "b2sgiejd", "4zyo2woj", "r39y8kgu"]
reviewed_commit: 6d5608c7358f4ada52babe8229bc2a3774d4378f
worktree: worktree-entry-without-prompts
---

# Create and enter RoboRepo worktrees without a permission prompt in any harness

## Summary

RoboRepo's delivery and plan workflows put every worktree in one folder outside the repo, by
default `~/.worktrees/<repo>`. Getting a session into a new worktree takes two steps in Claude Code,
and each asks for approval today:

1. **Creating it.** The agent runs `git worktree add`, which Claude's sandbox blocks, so it reruns
   the command outside the sandbox. That needs a person's approval in default mode and the auto-mode
   classifier's approval in auto mode, which can time out.
2. **Entering it.** Moving the session in with `EnterWorktree` shows a permission prompt every
   time, about five times a day. It is the most frequent prompt left in the plan workflow.

Neither step can run unattended, so the plan-suite commands cannot yet run from a queue.

This plan removes both approvals. A new `roborepo delivery worktree` command creates the worktree
in the right folder with the same guards the rules describe today, and runs without approval like
the other `roborepo delivery` commands. For entering, RoboRepo decides one worktree folder per repo
and decides whether a given worktree may be entered. Each harness carries
that decision out its own way: Codex through its sandbox workspace roots, Claude through a
`PermissionRequest` hook, and opencode, once it is supported, through whatever its permission system
offers. Entering any other folder keeps prompting.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Worktree folder | The one folder a repo's linked worktrees go in, outside the repo. Today's rule text resolves it in three steps (see Current state) |
| Registered worktree | A linked worktree Git lists for the repo, found from `<primary>/.git/worktrees/<name>/gitdir` |
| Plan store worktree | The reserved, locked worktree `repo_plans` on branch `repo-plans`. It sits inside the worktree folder, and plan files change only through `roborepo plans` commands |
| Harness provider | A harness's manifest (`globals/harnesses/<id>/provider.json`) and adapter (`scripts/harnesses/<id>/index.mjs`), as `docs/internal/harness-provider-interface.md` defines them |
| Default and override | A platform behavior that runs for every provider unless the provider's adapter supplies its own method for it |

### Why entering a worktree prompts in Claude: verified evidence

An investigation on December 3–5, 2026 read the Claude Code 2.1.330 binary bundled with the desktop
app and ran live tests. Full notes: `worktree-entry-prompt-findings.md`, with the test script
`test-worktree-entry-hooks.sh`, in the side-session notes of session `local_ef0e226d`.

- `EnterWorktree` raises a hard-coded safety-check prompt for any target outside
  `<repo>/.claude/worktrees/`. The check reads no setting or path list.
- These do not lift it: `permissions.allow` rules, `additionalDirectories`, a symlinked
  `.claude/worktrees`, and a `PreToolUse` hook that answers allow. Claude Code overrides the
  `PreToolUse` answer and logs that the rule check objected.
- A `PermissionRequest` hook matched on `EnterWorktree` that answers
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`
  removed the prompt in all three runs:

| Run | Result |
| --- | --- |
| No hook, headless default mode | Prompt |
| `PreToolUse` allow, headless | Prompt; the hook fired and was overridden |
| `PermissionRequest` allow, headless default mode | Entered the worktree, no prompt |
| `PermissionRequest` allow, headless auto mode | Entered the worktree, no prompt |
| `PermissionRequest` allow, desktop-app session | Entered the worktree; the transcript recorded `permissionDecision {decision: accept, source: hook, reasonCode: safetyCheck}` |

### Why creating a worktree needs approval: verified evidence

Checked on December 5, 2026, from this machine's Claude settings and transcripts:

- `generated/claude/settings.json` runs Bash in Claude's native sandbox with
  `autoAllowBashIfSandboxed`. The sandbox cannot write the repo's `.git/worktrees/` or
  `~/.worktrees/roborepo/`: `touch` in either failed with "Operation not permitted". `git worktree
  add` writes both, so it fails inside the sandbox.
- `git worktree add` is in neither the sandbox's `excludedCommands` nor the `Bash(...)` allow rules.
  Rerun outside the sandbox, it goes through the normal permission check: a prompt in default mode,
  the auto-mode classifier in auto mode.
- Since the native sandbox landed on November 22, every one of the 22 `git worktree add` calls into
  `~/.worktrees/` in this repo's Claude transcripts ran outside the sandbox. One on December 2 failed
  in auto mode because the classifier gave no verdict.
- `roborepo delivery fetch`, `update-main`, and the other `roborepo delivery` commands are both in
  `excludedCommands` and allowed by the `guarded-delivery` behavior in
  `manifests/inventory/agent-permissions.json`, so they run without approval. There is no RoboRepo
  command that creates a worktree; `roborepo git worktrees` only inspects, cleans up, and restores.

### Why Codex cannot create a worktree inside its sandbox: verified evidence

Checked on December 6, 2026, with Codex CLI 0.166.0's own sandbox (`codex sandbox`, macOS
Seatbelt) on a fixture repo, in `workspace-write` mode with the worktree folder as a writable root
and the primary checkout as the working directory:

| Command | Result |
| --- | --- |
| `git worktree add --no-track -b feat-a <folder>/feat-a origin/main` | Fails: cannot create `.git/refs/heads/feat-a.lock` (Operation not permitted). Codex keeps `.git` read-only even inside a writable root |
| `git fetch origin` | Fails: cannot open `.git/FETCH_HEAD` |
| `git worktree add` with `.git/worktrees`, `.git/refs`, and `.git/logs` added as writable | Succeeds. Git warns that it cannot write `.git/packed-refs.lock` and exits 0, the same warning the plans store grants already accept |

By default Codex runs a command its rules allow inside its sandbox. The repo shows this:
`scripts/harnesses/codex/plans-store-grants.mjs` exists because `roborepo plans save`, which
`rules/roborepo.rules` allows, failed in Codex on the store worktree's `index.lock` until its exact
Git paths were granted. Run that way, `roborepo delivery worktree` would fail as above.

Codex 0.166.0 also lets the agent ask to run a command outside the sandbox. Its built-in
instructions, read from the binary, say such a request needs no approval when an allow rule
matches: the agent runs the command "outside the sandbox" if a rule "allows it to run
unrestricted". Whether a RoboRepo `prefix_rule(..., decision="allow")` line counts, and whether
the agent asks for it reliably, was not tested with a live Codex agent. Design section 5 says how this plan uses it and checks it.

### Current state

Three pieces of code each know part of the worktree folder, and they disagree:

| Code | What it returns | Used by |
| --- | --- | --- |
| `worktreeFolder()` and `configuredRoot()` in `scripts/cli/worktree-policy.mjs` | The plans config's `worktreeRoot` itself (`~/.worktrees`), else the folder the user confirmed for cleanup on the portal. No last fallback | Worktree cleanup (`scripts/cli/worktree-cleanup.mjs`, `worktree-observations.mjs`, `worktree-cleanup-optin.mjs`) |
| `loadPermissionWorkspaceRootsForCwd()` in `scripts/harnesses/permission-workspace-roots.mjs` | `<worktreeRoot>/<worktreeRepoName>` plus any `workspaceRoots` entries in the plans config; nothing for a repo without a plan store | Codex, through its optional `permissions.workspaceRoots` adapter method |
| `globals/system/rules/shared/09-deliver-finished-work.md` | Plan store `<worktreeRoot>/<worktreeRepoName>` → the portal-confirmed cleanup folder → `~/.worktrees/<repo name>` | Agents, as instructions |

Other facts the design builds on:

- `scripts/cli/permissions-render.mjs` (`permissionOptionsForProvider`) calls a provider's optional
  `permissions.workspaceRoots({ cwd })` and `permissions.writablePaths({ cwd })` during
  `roborepo update` and passes the results to that provider's `permissions.render`. Codex is the only
  implementer, and Codex's render is the only one that reads `workspaceRoots`: Claude's and
  Gemini's renders ignore the option.
- `scripts/harnesses/permission-workspace-roots.mjs` sits in shared harness code but only the Codex
  adapter calls it. The Codex render functions themselves (`renderCodexConfig`,
  `renderCodexRules`) also live in the shared `scripts/harnesses/permissions-render.mjs`; that
  older leak is not this plan's to move.
- Platform code already reads worktrees in-process, without spawning Git:
  `repositoryGitDirs()` and `locateStore()` in `modules/plan-suite/plan-store.mjs` find a checkout's
  common Git directory and its plan store worktree, and `linkedWorktrees()` in
  `modules/repositories/worktree-inventory.mjs` lists the registered worktrees.
  `repositoryFamily()` in `globals/harnesses/claude/hooks/repo-write-scope.mjs` keeps its own copy
  of that logic, because installed hooks cannot import relative paths.
- `repositoryRecordFor()`, which finds a repo's registry record, lives in
  `scripts/cli/worktree-policy.mjs`, outside `modules/`. Its only other caller is
  `scripts/cli/worktree-cleanup.mjs`.
- `linkedWorktrees()` reads Git's administrative files and leaves out the reserved store worktree
  unless asked. It spawns Git only for a reftable repo, to read a worktree's HEAD.
- Installed Claude hooks are copies under `~/.claude/hooks/`. A hook that needs platform code finds
  the app root from `~/.roborepo/app-root.json` and imports the module from there:
  `globals/system/hooks/claude/prune-side-session-notes.mjs` already does this.
- Core Claude hooks are wired in `globals/harnesses/claude/hooks-claude.json` and
  `generated/claude/settings.json`; `scripts/test/core-hook-wiring-check.mjs` asserts the two agree.
- No opencode provider exists in the repo yet.

## Goals

- An agent creates a new worktree in the repo's worktree folder with one RoboRepo command, without
  approval, in Claude and Codex.
- An agent in Claude or Codex enters a registered worktree of the current repo under that repo's
  worktree folder without a permission prompt, from the CLI and the desktop app, in default and
  auto mode.
- Entering anything else still prompts: a folder outside the worktree folder, another repo's
  worktree, an unregistered folder, and the plan store worktree.
- One resolver answers "which folder is this repo's worktree folder", for plan and no-plan work
  alike, and every consumer reads it: delivery, plan commands, Codex's sandbox, Claude's hook, and
  worktree cleanup. Each repo's worktrees go in `~/.worktrees/<repo name>` by default.
- The plan-suite commands can run unattended, for example from a queue, without a person approving
  each worktree entry.
- The trust is a harness-neutral provider capability with a default and per-provider overrides, so
  a new harness such as opencode gets it by supplying an adapter, not by editing platform code.

## Non-goals

- Moving worktrees into `.claude/worktrees/`, or launching sessions straight into a worktree. Both
  are settled; see the Decision Log.
- The `change_directory` re-filing problem and the hardcoded `.claude/worktrees` segment in
  `isToolOwned`. Keep local agent work within useful boundaries: Claude (`46qth5z8`) owns both.
- Building the opencode provider. This plan only leaves room for it.
- Making `repo-write-scope.mjs` read the shared worktree reader. It runs on every Read, Write, and
  Edit, and works today.

## Proposed design

### Flow

```mermaid
flowchart TD
  A["Agent asks to enter folder T"] -->|"harness raises its permission check"| B["Provider adapter translates the request"]
  B -->|"calls"| C["Platform: worktreeEntryDecision(cwd, T)"]
  C -->|"reads"| D["Platform: resolveWorktreeFolder(repo)"]
  C -->|"trusted"| E["Adapter answers allow in the harness's format"]
  C -->|"not trusted or unsure"| F["Adapter gives no answer; the normal prompt shows"]
```

The platform owns both decisions. A provider adapter only translates its harness's input and
output, so no harness gets a looser or stricter rule than another.

### 1. One resolver for the worktree folder

A new module, `modules/repositories/worktree-folder.mjs`, exports
`resolveWorktreeFolder(primaryPath, { stateRoot })`. It returns `{ folder, source }`, or null when
the repo cannot be read.

| Order | Source | Folder |
| --- | --- | --- |
| 1 | `plan-store` | `<worktreeRoot>/<worktreeRepoName>` from `plans/plans-config.json`, using the plan store's own `storeRootFolder` expansion; `worktreeRepoName` defaults to the primary checkout's folder name |
| 2 | `confirmed` | The folder the user confirmed for cleanup on the portal: the registry record's `worktreeCleanup.root`, found with `repositoryRecordFor` |
| 3 | `default` | `~/.worktrees/<primary checkout folder name>` |

Rules:

- The folder is returned as a realpath when it exists, so it compares correctly with a resolved
  target. A folder that does not exist yet is returned as written.
- A candidate is skipped when it is the home folder, a filesystem root, or contains the primary
  checkout. Trusting any of those would trust far more than worktrees. The next source applies.
- The module imports only from `modules/`, so an installed hook can import it from the app root.
  `repositoryRecordFor()` moves from `scripts/cli/worktree-policy.mjs` into
  `modules/repositories/registry.mjs` for this, and `worktree-cleanup.mjs` imports it from there.
  Checked: everything `plan-store.mjs`, `registry.mjs`, and `worktree-inventory.mjs` import resolves
  inside the app root. One path already leaves `modules/` (`modules/plan-suite/index.mjs` imports
  `scripts/cli/markdown-render.mjs`, which imports nothing), and that is fine for a hook that loads
  the module from the app root.
- The module names no harness. Anything that only one harness needs lives in that harness's
  provider (see section 3).

Consumers after this plan:

| Consumer | Change |
| --- | --- |
| `permission-workspace-roots.mjs` | Becomes the platform default described in section 3: its first root comes from `resolveWorktreeFolder`, and the extra `workspaceRoots` entries from the plans config stay. A repo without a plan store now gets a root too (source 2 or 3). The Codex adapter stops calling it |
| `worktree-policy.mjs` (cleanup) | `worktreeFolder()` returns the resolver's folder. Today it returns the plans config's `worktreeRoot` itself (`~/.worktrees`, which holds every repo's worktrees), so automatic cleanup may remove a worktree of this repo from anywhere under `~/.worktrees`. After this, only from `~/.worktrees/<repo name>`. This only narrows what cleanup may touch, and every roborepo worktree already lives in the narrower folder. Cleanup still needs a folder from the `plan-store` or `confirmed` source. It ignores the `default` source, so a repo with no plan store and no confirmed folder still gets no automatic cleanup, as today. `configuredRoot()` returns the resolver's folder only when the source is `plan-store`, and null otherwise. Its callers depend on that: the cleanup opt-in (`worktree-cleanup-optin.mjs`) falls back to the user's confirmed folder when it is null, and `worktree-observations.mjs` labels the folder "From plans config" only when it is set. The `record` parameter of `worktreeFolder()` and the `recordedRoot()` helper are removed if the resolver's own registry lookup makes them unused |
| The rule text | Names the same three steps and says the folder is trusted |

### 2. The entry decision

The same module exports `worktreeEntryDecision({ cwd, target, stateRoot })`. It returns
`{ trusted: true, folder }` only when all of these hold, and `{ trusted: false, reason }` otherwise:

1. `cwd` resolves to a checkout of a Git repo, found with `repositoryGitDirs()`.
2. `target`'s realpath equals the path of a registered worktree of that same repo, listed by
   `linkedWorktrees()` without the reserved store worktree.
3. `target` sits inside the folder `resolveWorktreeFolder` returns.
4. `target` is not the plan store worktree that `locateStore()` returns. Step 2 already excludes it;
   this check keeps the rule explicit if `linkedWorktrees()` changes.

A relative `target` resolves against `cwd`. Any error, unreadable file, or path that does not
resolve returns `trusted: false`. The function spawns no Git process of its own; it inherits
`linkedWorktrees()`'s one exception for reftable repos. A worktree of a different repo nested
inside the current one is not trusted, so entering it still prompts.

### 3. The provider capability

The trust becomes an adapter method on the existing `permissions` group, so it needs no new
capability flag.

Provider boundary: platform code (`modules/`, `scripts/cli/`, shared files under
`scripts/harnesses/`) holds only the decision and the default, and names no harness. Logic that
only one harness needs lives in that harness's provider: Claude's under
`globals/harnesses/claude/` and `scripts/harnesses/claude/`, Codex's under
`scripts/harnesses/codex/`. A provider changes the default only through its adapter's override.

| Provider | How it trusts the folder | Where |
| --- | --- | --- |
| Default (any provider without an override) | Platform passes the trusted roots (`resolveWorktreeFolder`'s folder plus the plans config's extra `workspaceRoots`) to `permissions.render` as `workspaceRoots` during `roborepo update` | `scripts/cli/permissions-render.mjs`, reading `scripts/harnesses/permission-workspace-roots.mjs` |
| Codex | Uses the default, which its render already turns into sandbox workspace roots. Its adapter drops its own `workspaceRoots` method, since the default now supplies the same roots | `scripts/harnesses/codex/index.mjs` |
| Claude | Override: a runtime hook, since the safety check ignores every rendered setting. Its `permissions.trustWorktreeFolder` method returns nothing to render and names the hook | `scripts/harnesses/claude/index.mjs`, `globals/harnesses/claude/hooks/worktree-entry-trust.mjs` |
| Gemini | Default, which has no effect: its render ignores `workspaceRoots` (checked). Gemini prompts as it does today; a Gemini override is separate work | — |
| opencode | Not built. Its adapter supplies an override or uses the default once its permission mechanism is verified | — |

Contract: `trustWorktreeFolder({ cwd })` returns the workspace roots the provider's
`permissions.render` should receive for worktree trust. The platform's default returns the trusted
roots above. Claude's override returns `[]`, because its hook carries the trust at runtime and its
render ignores workspace roots. The platform looks for `adapters.permissions.trustWorktreeFolder`
and calls it instead of the default when present. `docs/internal/harness-provider-interface.md` documents the method in the
"Provider-owned sandbox additions" section, and `scripts/test/delivery-synthetic-provider-check.mjs`
proves a fabricated provider gets the default and one with an override does not.

### 4. Claude's hook

`globals/harnesses/claude/hooks/worktree-entry-trust.mjs` is wired as a core hook under
`PermissionRequest` with matcher `EnterWorktree` in `hooks-claude.json` and
`generated/claude/settings.json`. It installs to `~/.claude/hooks/provider/` through the existing
manifest row.

`EnterWorktree`'s input schema names the target `path` (checked against the tool's schema in
Claude Code; `name` is the other, mutually exclusive field, which creates a worktree under
`.claude/worktrees/` and never reaches this check). A `PermissionRequest` hook receives the tool's
input as `tool_input`, so the hook reads `tool_input.path`.

| Input | Output |
| --- | --- |
| `tool_input.path` passes `worktreeEntryDecision` with the hook's `cwd` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` |
| The decision is not trusted | No output, exit 0; Claude shows its normal prompt |
| Input fails to parse, `path` is missing, or the app root or module cannot be loaded | No output, exit 0 |

The hook finds the platform module through the same app-root lookup as
`prune-side-session-notes.mjs`. It never answers deny: refusing is the prompt's job.

### 5. Creating the worktree: `roborepo delivery worktree`

A new command, defined in `manifests/platform/cli/command-definitions/delivery/worktree.command.json`.
It follows the other delivery commands' split: `scripts/cli/delivery.mjs` parses arguments and
prints the result, and the Git work lives in `modules/delivery/operations.mjs` beside
`fetchTrackingRefs()`, which step 2 reuses instead of fetching again:

```text
roborepo delivery worktree <branch> [<remote>] [--json]
```

It does what `09-deliver-finished-work.md` tells agents to do by hand today, as one guarded step:

1. Refuse when the branch name exists locally or on the remote, or the target folder exists.
2. Refresh the remote's tracking refs, as `roborepo delivery fetch` does.
3. Run `git worktree add --no-track -b <branch> <folder>/<branch> <remote>/<default branch>`,
   where `<folder>` comes from `resolveWorktreeFolder`.
4. Print the worktree path and its Git administrative name, which `/plan-execute` passes to
   `roborepo plans start --worktree`.

It never moves the primary checkout and never reuses a worktree; deciding whether an existing
worktree is safe to reuse stays with the agent and `/plan-execute`.

Two existing lists make a RoboRepo command run without approval, and the new command needs both:

| List | What it decides | How the new command gets in |
| --- | --- | --- |
| `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in `scripts/harnesses/claude/sandbox-settings.mjs` | Which `roborepo` commands Claude runs outside its sandbox (`excludedCommands`) | Already covered: the list matches by prefix, and `delivery` is on it |
| The `guarded-delivery` behavior in `manifests/inventory/agent-permissions.json` (kind `commands`, bucket `allow`) | Whether the command needs approval: Claude's `Bash(...)` allow rules, and Codex's `permission-check.mjs` hook | Add `["roborepo", "delivery", "worktree"]` to its commands |

Both reach the live harness config on the next `roborepo update`. That covers Claude. In Codex the
allow rule removes the approval, but the command still runs inside Codex's sandbox, where
`git fetch` and `git worktree add` both fail (see "Why Codex cannot create a worktree inside its
sandbox").

**Superseded on 2026-12-07** (see the Decision Log entry of that date): under RoboRepo's installed
`managed-workspace` profile, neither an allowed command nor an escalated rerun leaves the
sandbox, so the Codex adapter now grants the repo's Git paths for creating and committing in a
worktree (`scripts/harnesses/codex/delivery-grants.mjs`), with protected branches kept read-only.
The rest of this section records the earlier design.

Codex gets past it by escalating, which the owner chose (see the Decision Log). The live check on
2026-12-06 found escalation unnecessary: an allowed command already ran outside Codex's sandbox (see
the Decision Log entry of that date); the rule keeps escalation as the fallback. The Codex rule
fragment `globals/system/rules/codex/90-codex-specific.md` tells Codex agents to ask to run
`roborepo delivery` commands, including `roborepo delivery worktree`, outside the sandbox. The
existing `guarded-delivery` allow rule in `rules/roborepo.rules` should then approve that request
without a prompt. No sandbox grant widens, and the command itself names no harness.

This rests on Codex 0.166.0's built-in instructions, not on a test. `/plan-execute` confirms it
first, before building on it: a live Codex agent in default approval mode runs
`roborepo delivery worktree` on a fixture repo outside the sandbox with no prompt. If that fails,
the fallback is to leave Codex creation out of this plan. Codex keeps today's approval for creating
a worktree, entry still works through its workspace roots, the rule fragment says so, and a
follow-up plan is proposed. Granting Git paths in Codex's sandbox is not the fallback.

### 6. Recording how to make an agent action run without approval

Each time an automated step needs approval, someone works out the same answer again: which list
decides the sandbox, which decides approval, and why a guarded RoboRepo command beats an allow rule
for a raw command. `local/skills/roborepo-development/SKILL.md` gets a short section, "Letting
agents run an action without approval", with the pattern this plan follows:

1. Wrap the action in a `roborepo` command that checks its inputs and refuses unsafe states, rather
   than allowing the raw command (`git`, `gh`, a shell pattern). An allow rule matches text; it
   cannot check where a command writes or what state it starts from.
2. Add the command's definition under `manifests/platform/cli/command-definitions/`.
3. Add it to a `commands` behavior in `manifests/inventory/agent-permissions.json`, usually an
   existing one with bucket `allow`. That one entry renders Claude's allow rule and Codex's command
   approval, and shows it in the Config panel.
4. Check each harness's sandbox separately, in that harness's provider. Claude: if the command
   cannot run inside Claude's sandbox, add its subcommand to `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`
   in `scripts/harnesses/claude/sandbox-settings.mjs` with the reason, unless a prefix already
   covers it; never exclude a command that launches other programs. Codex: an allowed command
   still runs inside Codex's sandbox, so grant the exact paths it writes through the Codex
   adapter's `writablePaths`, as `scripts/harnesses/codex/plans-store-grants.mjs` does.
5. Run `roborepo update`, then run the command from a fresh session in default mode and confirm no
   prompt.

The section points at `roborepo delivery worktree` and `roborepo delivery update-main` as worked
examples, and at the case study below for the reasoning.

### 7. Inventory and rule text

| File | Change |
| --- | --- |
| `manifests/inventory/agent-permissions.json` | Add `roborepo delivery worktree` to the `guarded-delivery` behavior's commands |
| `manifests/inventory/agent-permissions.json` | Update `repo-write-boundary`'s description: worktrees of the current repo in its worktree folder are entered without a prompt in harnesses that support it. The description names no harness or mechanism; `docs/internal/harness-provider-interface.md` says how each provider does it. No new setting; see the Decision Log |
| `globals/system/rules/shared/09-deliver-finished-work.md` | Replace the hand-run `git worktree add` steps and the folder table with `roborepo delivery worktree <branch>`. Say that entering the new worktree needs no prompt, and that a prompt means the target is outside the resolved folder. The shared rule names no harness tool; `EnterWorktree` stays in the Claude rule below |
| `globals/packages/plan-suite/skills/plan-execute/SKILL.md` | Steps 5 and 10 create the worktree with `roborepo delivery worktree` instead of resolving the folder by hand |
| `globals/system/rules/claude/90-claude-specific.md` | Say `EnterWorktree({ path })` into the worktree folder is trusted by a hook, and a prompt means the target is outside it; do not work around it |

## Implementation plan

- [x] Move `repositoryRecordFor()` into `modules/repositories/registry.mjs`.
- [x] Add `modules/repositories/worktree-folder.mjs` with `resolveWorktreeFolder` and
      `worktreeEntryDecision`, and its check script.
- [x] Point `permission-workspace-roots.mjs` at the resolver, make it the default that
      `permissionOptionsForProvider` applies unless the provider has a `trustWorktreeFolder`
      override, and remove the Codex adapter's own `workspaceRoots` method. Update
      `codex-plans-store-grants-check.mjs`, which calls that method directly today, to assert the
      roots in Codex's rendered config instead.
- [x] Make `worktreeFolder()` and `configuredRoot()` in `worktree-policy.mjs` read the resolver as
      section 1 describes (cleanup ignores the `default` source; `configuredRoot()` is set only for
      `plan-store`), remove what that leaves unused, and extend
      `scripts/test/worktree-lifecycle-check.mjs` for both rules.
- [x] Add `roborepo delivery worktree` and its command definition, add it to `guarded-delivery`,
      and run `roborepo update` so Claude's settings exclude and allow it.
- [x] Add `worktree-entry-trust.mjs`, wire it in `hooks-claude.json` and
      `generated/claude/settings.json`, and add Claude's `trustWorktreeFolder` override.
- [x] Extend the synthetic provider check for the default and the override.
- [x] Update the inventory, the two rule files, `/plan-execute`, and the docs listed under
      Documentation impact.
- [x] Add the "Letting agents run an action without approval" section to
      `local/skills/roborepo-development/SKILL.md`.
- [x] Before the Codex rule change, confirm live that a Codex agent escalates
      `roborepo delivery worktree` without a prompt (design section 5). Then add the escalation
      guidance to `globals/system/rules/codex/90-codex-specific.md`, or apply the fallback. — Done:
      the live check passed without needing escalation (Decision Log, 2026-12-06), so no fallback;
      the rule fragment says the command runs outside the sandbox and to escalate if it ever fails.
- [x] Run `roborepo update`, then create and enter a worktree under `~/.worktrees/roborepo/` from a fresh
      desktop session and from `claude -p` in default and auto mode. — The `claude -p` runs passed
      with this branch's hook loaded through `--settings` (see Not tested); the installed-config and
      desktop and Codex runs wait for the merged install; see After merge.

- [x] Make `roborepo delivery worktree` work in Codex under RoboRepo's installed `managed-workspace`
      profile, then rerun the Codex live check below. See the open finding under Review. — Done
      in PR #141 (a1cd12a5, 13f238a4, a3abc985): Codex profile grants with protected branches and
      remote HEADs read-only, verified under `codex sandbox` (see Not tested). The owner reruns the
      interactive Codex live check after merging PR #141 and running `roborepo update` (After merge).

### After merge, before `/plan-close` completes

`/plan-close` writes a case study with the `case-study` skill before it completes this plan. Subject:
how RoboRepo builds its list of actions agents may run outside the sandbox without approval: the
decision to wrap each such action in a guarded `roborepo` command, recorded once in
`agent-permissions.json` and the sandbox exclusion list, and rendered for each harness, instead of
allowing raw commands per harness. Use this plan's worktree creation and entry as the main example,
and cite the merged code. Save it where the owner keeps case studies; if Closing a plan writes its
case study to a folder you chose once (`r39y8kgu`) has landed, `/plan-close` does this step
through it. It runs after merge because the case study describes landed code. This is a note
rather than a checkbox so the completion preflight, which treats every unchecked task as
unfinished, can still move the plan to review.

`/plan-close` also has the owner run two live checks after the merged `roborepo update` from
`main`, and confirms both before it completes this plan. They need the merged hook and allow rule in
the owner's live `~/.claude` and `~/.codex`, so they cannot run before merge:

1. Claude: in a fresh desktop-app session in default mode in the primary checkout, ask the agent to
   run `roborepo delivery worktree <some-branch>` and then `EnterWorktree({ path })` into the path
   it prints. Expected: no approval prompt for either step. Then ask it to `EnterWorktree` into
   `~/.worktrees/roborepo/repo_plans`. Expected: Claude's "Enter the worktree at …?" prompt.
2. Codex: in a fresh Codex session in default approval mode in the primary checkout, ask the agent
   to run `roborepo delivery worktree <some-branch>` and then edit a file in the new worktree.
   Expected: no prompt for either.

A failure in either is a bug to fix in a follow-up change before `/plan-close` completes.

## Validation

Tests, each failing before the change and passing after:

| Check | Asserts |
| --- | --- |
| New `scripts/test/worktree-folder-check.mjs` | Each resolver source wins in order; a home, root, or primary-containing folder is skipped; a missing folder is returned as written |
| Same script, entry decision | Trusted: a registered worktree under the folder. Not trusted: the plan store worktree, an unregistered folder under the folder, another repo's worktree under the folder, a registered worktree outside the folder, a non-Git `cwd`, unreadable `.git` files |
| New `scripts/test/worktree-entry-trust-hook-check.mjs` | Runs the hook as a subprocess on fixture repos: prints the exact allow JSON for the trusted case, prints nothing and exits 0 for every other case and for malformed input or a missing app root |
| `scripts/test/core-hook-wiring-check.mjs` | The new `PermissionRequest` wiring agrees between source and generated settings |
| `scripts/test/delivery-synthetic-provider-check.mjs` | A fabricated provider without an override gets the folder in `workspaceRoots`; one with an override does not |
| New `scripts/test/delivery-worktree-check.mjs` | On a fixture repo with a remote: creates `<folder>/<branch>` from the remote default branch with no upstream; refuses an existing local branch, remote branch, or target folder; prints the path and administrative name |
| `scripts/test/codex-plans-store-grants-check.mjs` | Codex's rendered config still has `<worktreeRoot>/<worktreeRepoName>` for a plan-store repo, now from the default, and has `~/.worktrees/<repo name>` for a repo without a plan store |
| `scripts/test/worktree-lifecycle-check.mjs` | Automatic cleanup is blocked for a worktree under `worktreeRoot` but outside `<worktreeRoot>/<worktreeRepoName>`, and for a repo whose only folder source is `default` |

Register each new check script in `scripts/test/check-groups.json` so CI runs it.

This work changes core hook wiring, generated settings, and provider config, so it runs the tests
above, then the repo's health check `bash scripts/doctor.sh --quiet`. CI runs the full gate on the
pull request; the full local suite is not rerun.

Live acceptance, after `roborepo update`:

- A fresh desktop-app session in default mode runs `roborepo delivery worktree <branch>` with no
  approval prompt.
- A fresh desktop-app session in the primary checkout enters a registered worktree under
  `~/.worktrees/roborepo/` with `EnterWorktree({ path })` and shows no prompt.
- The same session asked to enter `~/.worktrees/roborepo/repo_plans` shows the prompt.
- `claude -p` in default and auto mode, using the investigation's test script against the installed
  hook, enters without a denial.
- A fresh Codex session in default approval mode runs `roborepo delivery worktree <branch>` with no
  prompt, then works in the new worktree without a prompt. If the fallback applied instead, the
  Codex session prompts only for creation and the rule fragment says why.

## Risks

| Risk | Mitigation |
| --- | --- |
| A Claude Code update changes the `PermissionRequest` output format or stops running hooks for this safety check | The hook prints nothing on any doubt, so a format change brings back the prompt rather than allowing more. The live acceptance step is the regression check after a Claude update |
| The portal-confirmed cleanup folder is broad, such as a projects folder holding many repos | The decision also requires a registered worktree of the current repo, and the resolver skips home, root, and primary-containing folders |
| Codex's sandbox widens for repos without a plan store | Intended: those repos now get the same folder. The rendered root is the per-repo folder, never `~/.worktrees` itself |
| Codex stops approving an escalation request that matches an allow rule, or never supported it for RoboRepo's rules | The live check runs before the Codex rule change, and the fallback is recorded. Codex then prompts for creation as it does today; nothing wider is allowed |
| The hook cannot find the app root on an npm install | Same lookup as existing hooks, which read the `app-root.json` the CLI records when it installs hooks; failure means the prompt shows |

## Related plans

| Plan | Lifecycle | Relationship |
| --- | --- | --- |
| Keep local agent work within useful boundaries: Claude (`46qth5z8`) | backlog | Waits on this plan for its `change_directory` count only. It owns `isToolOwned` and the other Claude leaks in platform code; this plan adds no new one. No conflict |
| Automatic Worktree Cleanup as a Reversible Setting (`b2sgiejd`) | backlog | Plan-vs-plan conflict, settled by this plan. Its folder rule says plans config's `worktreeRoot` wins; this plan's Decision Log makes the cleanup folder `<worktreeRoot>/<worktreeRepoName>` and puts it in `resolveWorktreeFolder`. When `b2sgiejd` is promoted, its reconciler should read the resolver and its folder text needs that one change. This plan does not edit it |
| Keep local agent work within useful boundaries: Codex — Part 2: Credential protection (`4zyo2woj`) | completed | Landed dependency: its reviewed commit is on `main`. Its Codex profile is what renders the workspace roots this plan feeds. No conflict |
| Closing a plan writes its case study to a folder you chose once (`r39y8kgu`) | backlog | Optional: if it lands first, `/plan-close` writes this plan's case study. Not a dependency |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | Document `permissions.trustWorktreeFolder`, its default, and each provider's choice. Update "Provider-owned sandbox additions", which says Codex implements `workspaceRoots` itself |
| `docs/internal/hooks-internals.md` | Add the `PermissionRequest` hook and why `PreToolUse` cannot do this |
| `docs/user/reference/repositories.md` | Say where worktrees go, that `roborepo delivery worktree` creates them, and that entering them needs no prompt |
| `local/skills/roborepo-development/SKILL.md` | New section on letting agents run an action without approval (design section 6) |
| Case study (outside the repo) | Written after merge; see the After merge task |
| `docs/user/reference/roborepo-cli.md` | Add `roborepo delivery worktree` beside the other delivery commands |
| `docs/user/reference/config-control-panel.md` | List the new command under Guarded feature delivery, where `update-main` is listed |

## Not tested

- [x] `roborepo delivery worktree <branch>` creates a worktree in this repo's real worktree folder.
      — Verified by agent 2026-12-06 at 864eaaa7: `node scripts/cli/main.mjs delivery worktree
      probe-entry-k3tg` from this worktree → created `~/.worktrees/roborepo/probe-entry-k3tg`,
      worktree name `probe-entry-k3tg`, from `origin/main` with no upstream; the probe was removed.
- [x] Claude Code enters a registered worktree in the folder without a prompt when the hook is loaded,
      and prompts without it. — Verified by agent 2026-12-06 at 864eaaa7: `claude -p
      --permission-mode <mode> --settings <file wiring this branch's worktree-entry-trust.mjs>` from
      the primary checkout, asked to `EnterWorktree` into `~/.worktrees/roborepo/probe-entry-k3tg`
      → entered with no permission denial in `default` and in `auto` mode; the same run with an
      empty settings file → denied with Claude's "Enter the worktree at …?" prompt; the hook loaded,
      asked for `~/.worktrees/roborepo/repo_plans` → denied with the prompt.
- [x] Codex runs an allowed `roborepo delivery` command outside its sandbox without a prompt. —
      Verified by agent 2026-12-06 at 864eaaa7: `codex exec -s workspace-write` (Codex 0.166.0,
      approval `never`) in a fixture repo under the home folder, outside every writable root:
      `roborepo delivery fetch origin` → "Refreshed refs/remotes/origin/*" and `origin/main`
      advanced, with no escalation request; control `git fetch origin` in the same setup → exit 255,
      "cannot open '.git/FETCH_HEAD': Operation not permitted". `roborepo delivery worktree` itself
      is not in the installed rules until the merged `roborepo update`, so `fetch`, from the same
      allow behavior, stood in for it.
- [x] Under a profile rendered by this branch, Codex's sandbox lets `roborepo delivery worktree`
      create a worktree and commit there, and refuses to move or create a protected branch. —
      Verified by agent 2026-12-07 at a1cd12a5: rendered the Codex profile with this branch's
      `renderPermissionsTo` for a fixture repo (origin default `trunk`) into a throwaway
      `CODEX_HOME`, then `codex sandbox` (Codex 0.174.0) ran `node scripts/cli/main.mjs delivery
      worktree probe-cx-k3tg` → "Created worktree …/probe-cx-k3tg … from origin/trunk, no upstream",
      exit 0; `git commit` in it → exit 0 (packed-refs.lock warning); `git update-ref
      refs/heads/trunk …` and `refs/heads/main …` → "Unable to create …/trunk.lock (main.lock):
      Operation not permitted". Control on the installed profile: the same fetch failed sandboxed,
      and `codex exec` with `require_escalated` (rollout shows the flag) failed the same way.

## Decision Log

- 2026-12-07 (user decision): Codex creates worktrees through profile grants, option A. The Codex
  adapter grants the repo's common Git directory `objects/**`, `worktrees/**`, `refs/heads/**`,
  `refs/remotes/**` and their logs, and `FETCH_HEAD`, and lists each protected branch's ref, lock,
  and log (`main`, `master`, each remote's recorded default branch, `ROBOREPO_PROTECTED_BRANCHES`)
  as `"read"`, which Codex applies over the wider grant. Owner's answer: "A: grant Git paths
  (Recommended)". Accepted cost: sandboxed Codex commands can create, move, or delete
  non-protected local branches and edit worktree admin files; a worktree's `.git` pointer file was
  already writable under the worktree folder root. Rejected: option B, leaving Codex creation out
  of this plan. Evidence: an escalated rerun stays inside the profile (Codex 0.174.0); Codex rules
  have no sandbox override; per-command grants (`exec_permission_approvals`) are off as "under
  development"; `"deny"` on a protected ref breaks Git reading it, `"read"` does not. This
  replaces the 2026-12-06 entries that rejected Git path grants and relied on an allowed command
  leaving the sandbox, which held only without the managed profile.
- 2026-12-07: Read-only carve-outs reach the render through a new optional adapter method,
  `permissions.readOnlyPaths({ cwd })`, beside `writablePaths`, rather than Codex's render
  computing them from the cwd itself. It keeps the per-repository inputs in one platform call and
  marks the provider as rendering per repository.
- 2026-12-07: `refs/remotes/**` is granted for every remote, not only `origin`, so
  `roborepo delivery worktree <branch> upstream` works too. Remote-tracking refs are a cache the
  guarded fetch rewrites before each creation.
- 2026-12-07: The guarded fetch's sandbox refusal (PR #138) now adds that, where the sandbox profile
  grants each repo's Git paths, the fix is `roborepo update` from that repo, and the Codex rule
  fragment says the same instead of asking to rerun outside the sandbox. The grants are rendered
  for the repo `roborepo update` runs in, like the plans store grants.

- 2026-12-06 (user decision): The two live acceptance checks (a fresh desktop session and a fresh
  Codex session after `roborepo update` from `main`) run after merge, before `/plan-close`
  completes, as a note beside the case study, instead of as open `## Not tested` entries that block
  approval. Both need the merged hook and allow rule in the owner's live harness homes. Rejected:
  installing this branch into the live homes before merge to run them now.

- 2026-12-06 (user decision): A cleanup folder that holds the main checkout is refused, option (a)
  of the escalated finding. The cleanup opt-in refuses such a folder with "keep this repo's
  worktrees in a folder of their own", and Home's proposal (`proposedWorktreeFolder`) never
  proposes one, so the opt-in agrees with the resolver, which skips such a folder. Rejected:
  option (b), letting cleanup alone keep such a folder, which would bring back a second folder rule.
  The owner's criteria: least friction, no security issue, least code.
- 2026-12-06 (user decision): The after-merge case study is a note `/plan-close` acts on, not a
  checkbox, option (a). The completion preflight treats every unchecked task as unfinished, so the
  checkbox would have kept the plan out of review. Rejected: moving it under Not tested, which is
  not a test.
- 2026-12-06 (user decision): Automatic cleanup stays on the narrow per-repo folder
  (`<worktreeRoot>/<repo name>`) rather than keeping the wider `worktreeRoot` for cleanup only. A
  stray worktree in another repo's folder is then only suggested, but the removal guards are the
  same either way, and the narrow folder needs no second folder rule.

- 2026-12-05: Worktrees live outside the repo, in one harness-neutral folder, not under
  `.claude/worktrees/`. Decided by the owner before this plan.
- 2026-12-05: Entering a worktree mid-session stays the workflow. Launching sessions straight into a
  worktree was rejected as less automatable. Decided by the owner.
- 2026-12-05: Adapter pattern. The platform decides what is trusted, and each harness provider
  carries it out its own way, with a default execution and a provider override where one exists.
  Decided by the owner.
- 2026-12-05: The hook only ever answers allow or nothing, never deny, so a bug can at worst bring
  back today's prompt.
- 2026-12-05: The entry decision reuses `repositoryGitDirs()`, `locateStore()`, and
  `linkedWorktrees()` rather than a new worktree reader. `repo-write-scope.mjs` keeps its own copy:
  switching it would put a dynamic import on the hottest hook for no behavior change.
- 2026-12-05: The trust is always on, with no setting to switch it off. The owner wants plan-suite
  commands to run unattended, and a prompt that shows after the worktree already exists confirms
  nothing. Quick changes are confirmed earlier, when the agent proposes working without a plan.
- 2026-12-05: Worktree creation moves into a `roborepo delivery` command rather than allowing
  `git worktree add` in the permission rules. An allow rule cannot limit where the worktree goes or
  check the branch first, and the sandbox would still block the command; a RoboRepo command carries
  the guards and runs outside the sandbox like the other delivery commands. Added at the owner's
  request, so the plan-suite commands can run unattended.
- 2026-12-05: The pattern for approval-free agent actions goes in the `roborepo-development` skill,
  not in a user doc. It guides people and agents changing RoboRepo itself, which is who repeats this
  work. Added at the owner's request.
- 2026-12-06: Keep local agent work within useful boundaries: Claude (`46qth5z8`) stays a separate
  plan. Its count of agents entering worktrees with the desktop app's `change_directory` waits until
  this plan lands, because the `EnterWorktree` prompt may be one reason agents use
  `change_directory`. Its provider-leak work does not wait. Decided by the owner.
- 2026-12-05: Worktree cleanup uses the same per-repo folder as delivery and trust,
  `~/.worktrees/<repo name>` by default. The owner confirmed each repo's worktrees belong there; the
  wider `~/.worktrees` was an inconsistency, not a choice.
- 2026-12-06: Codex creates worktrees by escalating: its rule fragment tells agents to run
  `roborepo delivery` commands outside the sandbox, and the `guarded-delivery` allow rule approves
  the request without a prompt. Rejected: granting the common Git directory's `worktrees/**`,
  `refs/heads/**`, `refs/remotes/**`, `FETCH_HEAD`, and `objects/**` in Codex's sandbox. That
  works, but it would let every sandboxed Codex command move local branches, including `main`.
  If the live check fails, Codex creation leaves this plan and keeps today's approval. Decided by
  the owner.

- 2026-12-06: The live Codex check passed without escalation. With Codex 0.166.0 in
  `workspace-write` and approval `never`, an allowed `roborepo delivery fetch` wrote the
  repository's `.git` and succeeded with no escalation request, while a plain `git fetch` failed
  in the same setup. So Codex runs a command that matches a RoboRepo allow rule outside its
  sandbox. The Codex rule fragment states that and keeps the owner's escalation step as the
  fallback if a command ever fails there. This differs from the plan's Context, which assumed an
  allowed command still runs inside the sandbox (the reason `plans-store-grants.mjs` exists);
  those grants are left as they are, since they are not this plan's to remove.
- 2026-12-06: Superseded by main's retirement of the Gemini provider (265a286e), merged in
  60cdfd5a: the Gemini override and its files are gone. Gemini overrides `trustWorktreeFolder` with an empty list rather than taking the
  default. Its render ignores workspace roots either way, so Gemini behaves as before, but a
  provider that takes the default renders per repository, and doctor's drift preview skips such a
  provider from other folders. The override keeps Gemini's drift check. Alternative: mark
  providers per repository only when their render reads the roots, which needs a new manifest flag
  for no behavior change.
- 2026-12-06: A provider's render counts as per-repository (doctor's `cwdDependent`) when it has no
  `trustWorktreeFolder` override or has `writablePaths`. That keeps Codex marked as before and
  Claude and Gemini unmarked.
- 2026-12-06: `worktreeFolder(mainPath, record)` keeps its `record` parameter; `recordedRoot()` is
  removed. Its callers already hold the registry record, and passing it avoids a second registry
  read per repository during Runtime refreshes.
- 2026-12-06: The plan-store source needs a readable plans config, not a non-empty `worktreeRoot`;
  a missing `worktreeRoot` falls back to `~/.worktrees` the way the plan store itself does
  (`storeRootFolder`).
- 2026-12-06: The remote default-branch lookup moved from `update-main.mjs` into
  `modules/delivery/operations.mjs` as `remoteDefaultBranch`, so `update-main` and
  `worktree` share one copy without an import cycle.
- 2026-12-06: The Branch Safety rule fragment (`06-branch-safety.md`) also names
  `roborepo delivery worktree` instead of the raw `git worktree add`, so it does not contradict the
  delivery rule. `docs/user/guides/plan/lifecycle/plan-suite.md` and
  `docs/internal/config-panel-internals.md` described the old folder rule and were updated too.
- 2026-12-06: `worktree-lifecycle-check.mjs`'s fixtures now keep worktrees in
  `<root>/trees/<repo>/`, the layout the per-repo cleanup folder expects. They sat beside the main
  checkout, which no per-repo folder can hold without also holding the checkout.

## Review

### Findings
- [x] Codex cannot create a worktree under the installed `managed-workspace` profile: the fetch in
      `roborepo delivery worktree` fails writing `.git/refs/remotes/origin/HEAD.lock`, and Codex
      0.174.0's rule-approved rerun outside the sandbox (`require_escalated`, no prompt) still fails the
      same way, so the profile keeps it sandboxed. Without the profile (`codex exec -s workspace-write`,
      0.166.0) the allowed command ran unsandboxed. Escalated to the owner on 2026-12-07, who chose to fix
      it in this plan. Options: grant exact `.git` paths in the profile (only approach shown to work; a
      new branch ref cannot be named in advance, and `refs/heads/**` lets any sandboxed command move
      `main`), or a Codex setting that lets a rule-approved rerun leave the profile (none found yet).
      Also: PR #138's refusal text tells Codex to rerun outside the sandbox, which does not help under
      the profile; revisit it with the fix. — Fixed (a1cd12a5, 13f238a4): owner chose the profile
      grants (Decision Log, 2026-12-07). Protected branches and each remote's HEAD stay read-only,
      and the refusal text and Codex rule now point to `roborepo update`.
- [x] The `refs/remotes/**` grant let a sandboxed command repoint `refs/remotes/<remote>/HEAD`,
      which the push guards read to find the default branch — fixed (13f238a4)
- [x] The read-only Codex profile test never asserted that no `"read"` entries render, so the
      empty-writable branch of the narrowing was untested — fixed in review (494304ca, c662695f)
- [x] `delivery-grants.mjs` comments did not name which command warns on `packed-refs.lock`, that
      remotes defined outside the repo's own `config` are not seen, or that `worktrees/**` makes
      each worktree's `commondir` writable — fixed in review (494304ca, c662695f)
- [x] A confirmed cleanup folder that holds the checkout is skipped while the opt-in still accepts
      and Home still proposes it — owner chose option (a); fixed (see Decision Log, 2026-12-06)
- [x] No test proved the `default` folder alone never enables cleanup — fixed (c106bee3)
- [x] The branch-move denial and the Claude and Codex hook docs still named a hand-run
      `git worktree add` — fixed (c106bee3)
- [x] `docs/internal/rules-parity-and-layering.md` described the old delivery steps — fixed (c106bee3)
- [x] `delivery worktree` had no success test for a nested branch name — fixed in review (d87958a4)
- [x] `delivery worktree` blamed a submodule or separate Git directory on "not inside a Git checkout"
      — fixed in review (d87958a4)
- [x] `harness-provider-interface.md` and the development skill still named the retired Gemini
      provider after main's retirement merged in — fixed in review (836d9a8c)
- [x] A remote defined only in an included or global config, or by its push URL alone, kept a
      writable HEAD — fixed in review (f0ff67d0, 738eca6c)
- [x] An inherited `GIT_CONFIG` or `GIT_COMMON_DIR` made the remote listing answer "none" and skip
      its fallback — fixed in review (9135ec20)
- [x] Listing the plans branch in `ROBOREPO_PROTECTED_BRANCHES` repeated a key in the Codex
      profile's TOML table — fixed in review (f0ff67d0)
- [x] The Codex rule told a reftable repo to run `roborepo update`, which grants it nothing — fixed
      in review (f0ff67d0)
- [x] Remote HEADs are locked only for remotes seen at render time (a later remote, or one an
      `includeIf` enables in some worktrees, stays writable until the next update), and a stale
      recorded default branch leaves the renamed default unprotected in the profile and the push
      guards — deferred to follow-up work, owner decision 2026-12-08

### Verification
- Validation pass 1 at 864eaaa7 (fresh-context subagent): not clean; 3 fix findings fixed in
  c106bee3, 1 escalated.
- Validation: clean on pass 2 at c106bee3 (fresh-context subagent). Its two notes: the plan body's
  Codex escalation text (pointer added to section 5), and that the Codex rule's "run outside the
  sandbox" rests on one `codex exec` run with approval `never`, which the open Codex entry under
  Not tested confirms after merge.
- Checks at c106bee3: worktree-lifecycle, protected-branch-push, docs-reference passed; pre-push ran
  doctor (102 checks). A mutation run without the `default` guard in `worktreeFolder` made
  worktree-lifecycle fail as intended. cli-surface-integration failed once on an interactive menu
  assertion this diff does not touch, then passed on rerun and on origin/main code.
- Validation: clean on pass 3 at 0e66eef0 (fresh-context subagent), after the owner's decisions.
  Notes only: `STATE_ROOT` is imported from `roots.mjs` in the new code and from `paths.mjs` in
  older CLI code (they agree), and the Codex rule's claim waits on the open Codex entry under Not
  tested.
- Handoff: main merged in (4eb6d0e3). CI failed there on worktree-snapshot-check and
  worktree-artifacts-check, whose fixtures kept worktrees directly under `worktreeRoot` instead of a
  per-repo folder; fixed in 8e179dc2, which the Validator has not reviewed. CI green at 8e179dc2
  (check on ubuntu-latest and macos-latest, windows-installer).
- Review sync: main merged in cleanly (fafd74b1, no new base commits since 4eb6d0e3).
- Review validation pass 1 at fafd74b1 (fresh-context subagent): clean. 8e179dc2's fixtures still
  test what they did and match the per-repo folder; worktree-snapshot, worktree-artifacts,
  worktree-folder, worktree-entry-trust-hook, delivery-worktree, worktree-lifecycle checks passed.
- Review validation pass 2 over the CodeRabbit fixes (c6a33c6e, 91150c90, 94f68026, 9f99b0f8): 2
  fix findings, fixed in d87958a4; two notes also fixed (d87958a4, 91897c7c).
- Review validation pass 3 at 91897c7c: clean (notes only).
- Checks at 91897c7c: worktree-folder, delivery-worktree, worktree-lifecycle, worktree-entry-trust-hook,
  codex-plans-store-grants, delivery-synthetic-provider, agent-workflow-rules passed; doctor passed
  (101 checks) at 9f99b0f8.
- Base sync 1 (f0e8891d): main's 0911860e conflicted in plan-execute/SKILL.md; kept main's step 4
  and the branch's step 5. Scoped validation pass on that path: clean. CI green at f0e8891d
  (check on ubuntu-latest and macos-latest, windows-installer).
- Base sync 2 (60cdfd5a): main's 4b2b5250 (Gemini provider retired) conflicted in
  permissions-render.mjs, config-panel-internals.md, and the Gemini files; took main's deletions
  and kept the branch's worktree-trust default. Scoped validation pass: 2 fix findings (stale
  Gemini text), fixed in 836d9a8c. delivery-synthetic-provider, codex-plans-store-grants,
  permissions-render-live-characterization, agent-permission-defaults, permission-harness-notes,
  core-hook-wiring, agent-workflow-rules passed; doctor passed (100 checks) at 60cdfd5a.
- CI green at 836d9a8cb46b3e4f6afc601ff35c8fd5f542152e (check on ubuntu-latest and macos-latest,
  windows-installer).
- CodeRabbit: its review at 8e179dc2 was handled in review (fixes in c6a33c6e, 91150c90, 94f68026,
  9f99b0f8); the re-review requested at 9f99b0f8 was rate-limited and has not arrived.

- Approval: the owner answered "Approve 836d9a8c" in the /plan-close session on 2026-12-07; recorded
  with `roborepo plans approve` after the merge.
- Landed: `roborepo plans landed` → absorbing commit ed8bc957f5fd5ec48f721992e328d365cde21ba9 on main.
- Live check, Claude (2026-12-07, after the owner ran `roborepo update` from ed8bc957): a fresh
  desktop session in default mode ran `roborepo delivery worktree probe-live-k3tg` and entered it
  with `EnterWorktree`; the owner confirmed no prompt for either. A second fresh session's first call,
  `EnterWorktree` into `~/.worktrees/roborepo/repo_plans`, was decided by Claude's safety prompt:
  its transcript records `permissionDecision` `user_temporary`, `reasonCode` `safetyCheck` (the owner
  approved it once). The installed hook printed nothing for `repo_plans` and the allow JSON for the
  probe worktree when run directly.
- Live check, Codex (2026-12-07): failed. `codex exec` (Codex 0.166.0, approval `never`, installed
  `managed-workspace` profile, writable roots include `~/.worktrees/roborepo`) ran `roborepo delivery
  worktree probe-codex-k3tg` sandboxed → "Fetch from remote origin failed (exit 255)"; `codex sandbox`
  shows the cause: "Unable to create '.git/refs/remotes/origin/HEAD.lock': Operation not permitted".
  No escalation was requested. Control: `codex exec -s workspace-write` in the same checkout ran
  `roborepo delivery fetch origin` → "Refreshed refs/remotes/origin/*", exit 0, so the allow rule takes
  the command outside the sandbox only without the managed profile. Codex also logged
  "hook: PreToolUse Failed" for one hook on both runs (not investigated).
- Codex live check rerun 2026-12-07 (Codex 0.174.0, installed profile, after PR #138 and a reinstall
  from main): the sandboxed run failed with the new sandbox refusal; Codex requested
  `require_escalated`, the allow rule approved it with no prompt, and the rerun failed with the same
  `.git` write error.
- Codex fix, validation pass 1 at a1cd12a5 (fresh-context subagent): 1 fix finding (remote HEAD
  writable), fixed in 13f238a4. Its note on the Codex rule's wording was also fixed there.
- Codex fix, validation pass 2 at 13f238a4 (fresh-context subagent): clean. Its two notes (user doc
  on per-repo rendering; the protected list is fixed at render time) were fixed in a3abc985, which
  was not revalidated.
- Checks at 13f238a4/a3abc985: codex-plans-store-grants, delivery-operations,
  delivery-synthetic-provider, permissions-render-live-characterization, agent-workflow-rules,
  rules-render-characterization, delivery-worktree passed; prose checks 3/3; doctor passed (101
  checks) at a1cd12a5. Live `codex sandbox` probes with origin/HEAD present and missing: fetch and
  `delivery worktree` succeed, repointing origin/HEAD is refused.
- Full local gate (`bash scripts/test/ci.sh`) once at a1cd12a5, because GitHub Actions produced no
  run for the first push: 422 passed, 2 failed. Rules drift was my fragment edit landing mid-run
  (`roborepo config rules --check` passes now). Base failure: `cli-surface-integration-check.mjs`
  fails the `sync-work-extra` menu assertion on main's checkout (1033aef3) too.
- CI green at a3abc9857b6ce94dbb51759e956c04a99f8127bd on PR #141 (check on ubuntu-latest and
  macos-latest, windows-installer); PR marked ready. CodeRabbit's review request was rate-limited.
- Review of the Codex fix, pass 1 at a3abc985 (fresh-context subagent): 1 fix finding (untested
  read-only branch) and 3 comment notes, fixed in 494304ca. Two escalations were checked and
  dropped. `worktrees/**` exposing `commondir`: `codex sandbox` on the installed profile rewrote a
  worktree's `.git` pointer under `~/.worktrees/roborepo` (exit 0), so the route already existed.
  A case-folded `refs/heads/MAIN.lock`: a Seatbelt literal deny on `main.lock` also refused
  `MAIN.lock`.
- Pass 2 at 494304ca: 1 fix finding (`config.worktree` comment) and 1 note, fixed in c662695f.
  Pass 3 at c662695f: clean. CI green at c662695f.
- Base sync 3 (0a545239): main's 80f85424 (#127) merged cleanly. Overlap pass: clean.
- Base sync 4 (2f3ac56a): main's 98b5b45f (#135) merged cleanly. Overlap pass: clean.
- CI green at 2f3ac56a. Base sync 5 (86ddd9ff): main's 6d54fa60 (#142) merged cleanly. It
  touches no file this branch changes.
- Checks at 2f3ac56a2ea50af6ccec1fae24840c9b9ef19970: codex-plans-store-grants, delivery-worktree,
  delivery-operations, delivery-synthetic-provider, permissions-render-live-characterization,
  worktree-entry-trust-hook, worktree-folder, core-hook-wiring, agent-permission-defaults, and
  delivery-wrap-up all passed. The pre-push doctor passed (102 checks), and
  `roborepo config rules --check` passed.
- CI green at 86ddd9ffd0d8f9917208be4fd09444555dfa1c99 on PR #141 (check on ubuntu-latest and
  macos-latest, windows-installer).
- `roborepo delivery request-review` at a3abc985: "CodeRabbit: no answer within 60 s"; the review
  was rate-limited and has not arrived.
- Approval: the owner answered "Approve 86ddd9ff" in this /plan-review session on 2026-12-07;
  recorded with `roborepo plans approve`. CodeRabbit's review then arrived and led to the three
  fix commits below, so that approval covers 86ddd9ff only.
- CodeRabbit fixes f0ff67d0 and 738eca6c: Validator pass at f0ff67d0 (fresh-context subagent):
  1 fix finding (inherited Git environment) and 2 notes (push-URL-only remotes, provider doc),
  fixed in 738eca6c and 9135ec20. The included-config, plans-branch, and `GIT_CONFIG` assertions
  in codex-plans-store-grants each failed against the code before its fix. CI green at
  9135ec20a3f7688b9bae18395f13a97dc80abbe8.
- Base sync 6 (65d39f5f): main's d8ad5fa0 merged cleanly. The overlap paths (codex/index.mjs and
  harness-provider-interface.md) gained only main's separate paired-skill-gate additions.
  codex-plans-store-grants, delivery-worktree, permissions-render-live-characterization,
  agent-permission-defaults, harness-manifest, hook-composition, and rules-render-characterization
  passed; the pre-push doctor passed.
- CI green at 65d39f5f5d929b97077ee66b4a8ca5338abad2ea on PR #141 (check on ubuntu-latest and
  macos-latest, windows-installer).
- Approval: the owner answered "Approve 65d39f5f" in this /plan-review session on 2026-12-08;
  recorded with `roborepo plans approve`.

- Close (2026-12-08): PR #141 merged as b183dd3e; CI green at
  b183dd3e8f3375e42eb8e6c26b56b8c488c76000 (run 47991145553).
- Live check, Codex 0.174.0 after `roborepo update` from main: a fresh interactive session in the
  primary checkout ran `roborepo delivery worktree probe-close-k3tg-cx` and committed a file there
  with no prompt; the commit warned about `packed-refs.lock` (excluded from the grants by design)
  and succeeded.
- Live check, Claude: a fresh desktop session ran `roborepo delivery worktree` and entered the new
  worktree with no prompt; the transcript records the entry's `permissionDecision` source as
  `hook`.
- Live check, Claude, plan store worktree: headless `claude -p` in default mode was refused entry
  to `~/.worktrees/roborepo/repo_plans` (Claude Code asked "Enter the worktree at …?"), while the
  same run into a project worktree entered without asking. In a desktop session the owner opened,
  the hook stayed silent and the desktop app answered its own request "once" without showing a
  card; that is the app's approval, outside RoboRepo.

### Result
- Status: complete
- Reviewed implementation commit: 65d39f5f5d929b97077ee66b4a8ca5338abad2ea
- Base commit: d8ad5fa0017e5f7e12084f51f3863f9810178a49

### Approval
- Decision: approved
- Reviewed implementation commit: 65d39f5f5d929b97077ee66b4a8ca5338abad2ea
- Confirmed by: human

## Completion summary

`roborepo delivery worktree` creates a worktree in the repo's worktree folder without approval, and
each harness now lets a session into that folder without a prompt: Claude through a
`PermissionRequest` hook that trusts only this repo's worktrees there, Codex through exact `.git`
grants in its managed-workspace profile. The plan store worktree still asks. The open finding about
remote HEADs added after render time and a renamed default branch is deferred to follow-up work by
owner decision. The case study about wrapping each agent action in one guarded command is in the
owner's notes repo at `diff-notes/content/posts/roborepo/one-guarded-command-per-agent-action.md`.

## Verification

- Completion gate: CI green on main at b183dd3e8f3375e42eb8e6c26b56b8c488c76000 (check on
  ubuntu-latest and macos-latest, windows-installer).
- Approved commit: 65d39f5f5d929b97077ee66b4a8ca5338abad2ea; approval fresh at close.
- Absorbing commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
- Docs of record checked against main: harness-provider-interface.md (`trustWorktreeFolder`),
  hooks-internals.md (`PermissionRequest` hook), repositories.md, roborepo-cli.md, and
  config-control-panel.md (`roborepo delivery worktree`), and the roborepo-development skill's
  "Letting agents run an action without approval" section.
- Live checks: Codex create-and-commit without a prompt; Claude create-and-enter without a prompt
  (hook source); plan store entry refused in headless Claude Code. Desktop-app entry into the plan
  store was approved by the app itself, not verified as a visible prompt.
