---
id: jwm5udx3
next_action: Approve the reviewed commit 0f5b2831 in /plan-review, then merge pull request #177 and run /plan-close; the Codex desktop-app check runs after the merge.
blocked_by: []
depends_on: []
related: ["ia1q1z9", "4zyo2woj", "qqiklnvo", "w4n8tq2d", "permva27", "8bjltk2n", "f0jwe76j", "x29i67oz", "r7zlk6zh", "pvgx8oh7"]
reviewed_commit: 7033bbf3b732ba29e83809bf4ee87d265c107bbf
worktree: codex-repo-aware-sandbox
case_study: write
---

# Codex runs RoboRepo's plan and delivery commands in whichever trusted repo it has open

## Summary

Codex runs each shell command in a **sandbox** that limits which files the command can write.
RoboRepo writes one machine-wide Codex sandbox profile, and that profile names the Git folders of a
single repo: the one where `roborepo update` last ran. In any other repo, creating a plan store or a
feature worktree fails.

This plan removes the per-repo paths from the profile. Instead, when Codex asks to run one of
RoboRepo's own guarded commands outside the sandbox, RoboRepo's existing Codex approval hook checks
the request and approves it. The answer depends on the repo the command runs in, so switching repos,
running sessions side by side, and opening a new repo need no permission refresh. Claude already runs the
same commands outside its sandbox.

A second, separate bug is fixed here too: one credential rule stops Codex from deleting or renaming
any folder on macOS, which makes `roborepo plans init` fail even with the right profile.

## Completion

Landed in main at 868fb1eb through pull request #177. Codex's machine-wide sandbox profile no longer
names any one repo's Git folders. RoboRepo's Codex approval hook, relabelled "verified command
approval", approves RoboRepo's guarded plan and delivery commands when they run in a trusted Git
repo, so they work in any such repo without running `roborepo update` there. `roborepo delivery
commit` gives Codex a guarded way to commit from a worktree. The fix to `plans init` cleanup and the
change to the credential rules that blocked deleting folders on macOS shipped in the same pull request.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Profile | The `managed-workspace` block RoboRepo renders into `~/.codex/config.toml`. Every Codex session on the machine reads it |
| Grant | A path in the profile that sandboxed commands may write |
| Escalation | Codex asking to run one command with fewer limits. The agent requests it with `sandbox_permissions: require_escalated` |
| Approval hook | `globals/harnesses/codex/hooks/permission-check.mjs`, which Codex calls on a `PermissionRequest`. It already approves verified feature-branch pushes |
| Guarded command | A `roborepo plans` or `roborepo delivery` command that checks its own target and refuses unsafe states |
| Git common folder | The `.git` folder a primary checkout shares with all its linked worktrees |

### Reported failure

In a private repo with no plan store and no GitHub rulesets, Codex failed `roborepo plans init` and
`roborepo delivery worktree` with `EPERM`. The profile named another repo's `.git`. Asking for
escalation changed nothing.

### Confirmed causes

Each was reproduced on Codex CLI 0.175.0 on macOS, with throwaway repos and RoboRepo's real renderer.

| # | Cause | Evidence |
| --- | --- | --- |
| 1 | **The profile follows the last update.** `scripts/cli/update-report.mjs`, `scripts/cli/packages.mjs`, and `scripts/cli/config-mutate.mjs` render for `process.cwd()`, and the last run replaces the previous repo's grants | `delivery worktree` fails with another repo's profile and succeeds with its own |
| 2 | **`plans init` also fails with the right profile.** The `*.pem` credential rule makes Codex refuse to delete or rename every folder. `createRemoteBranch` in `modules/plan-suite/plan-store.mjs` cannot remove its temp folder, and that error replaces the real result | The first run pushed the plans branch, then reported `EPERM`; a second run connected. With the `.pem` rule removed, the first run succeeds |
| 3 | **Escalation is ignored for allowed commands.** When a profile denies any reads, Codex keeps a command that matches an `allow` rule in the sandbox, even when it asks for escalation | With an `allow` rule no approval was raised and the write failed. With no rule, the hook approved it and the write succeeded |

Cause 2 reaches past RoboRepo: under this profile no sandboxed command can remove or rename a folder.
Cause 3 reaches past the guarded commands: `git add` and `git commit` also have an `allow` rule, so even
the user cannot approve one outside the sandbox.

### Related defects found

| Defect | Effect |
| --- | --- |
| The profile grants the last-updated repo's `.git` to every session | A session in another repo can write that repo's Git data |
| `workspaceRoots` in a repo's `plans/plans-config.json` is copied into the profile unchecked (`scripts/harnesses/permission-workspace-roots.mjs`) | A repo can widen the machine's sandbox |
| A granted worktree folder includes each worktree's `.codex/config.toml` | An agent can change the settings a later session there loads |
| A session rooted in a linked worktree cannot run `git commit`, even with the right profile | Codex keeps that worktree's own Git folder read-only |
| `scripts/cli/install-drift.mjs` skips Codex, because its output depends on the folder | `roborepo doctor` never reports stale grants |

### What Codex controls and what RoboRepo controls

| Codex | RoboRepo |
| --- | --- |
| Sandbox enforcement, and protection of `.git` and `.codex` in the open folder | The rendered profile, command rules, and hooks |
| When an approval is raised, and what an approved command may write | Which guarded commands the hook approves, and in which repos |
| Which folder a session is rooted in, and which repos are trusted | What each guarded command refuses |

Codex documents [permission profiles](https://learn.chatgpt.com/docs/permissions) (marked Beta),
[approvals](https://learn.chatgpt.com/docs/agent-approvals-security),
[hooks](https://learn.chatgpt.com/docs/hooks), and
[project config](https://learn.chatgpt.com/docs/config-file/config-advanced).

## Goals

- Guarded plan and delivery commands work in any repo Codex trusts, with no per-repo setup, when the
  remote uses HTTPS and the profile allows its host.
- Sessions in different repos work at the same time, and neither can write the other's Git data.
- Protected branches, push guards, the agent's separate identity, the plan store, and credential
  files stay protected. Security assessment lists every boundary that moves.
- A blocked command says which repo is active, what was blocked, and what to do, before it changes
  anything.

## Non-goals

- Turning on network access. An approved command keeps the profile's network setting, which is off by
  default. The GitHub agent identity allows `github.com` and `api.github.com` only. Other hosts stay
  blocked.
- SSH remotes. The credential rules hide `~/.ssh`, in approved commands too, so an SSH fetch or push is
  expected to fail. This plan reports it and does not expose the keys.
- Reftable repos (a newer Git format for storing branches): sandboxed writes stay unsupported.
- Approving raw `git` commands beyond the verified push that exists today. A raw `git commit` can be
  escalated after this plan, but only the user approves it.
- Other `roborepo` commands that write outside the open folder, such as `roborepo case-study save`. They
  keep their `allow` rule and today's behavior.
- `roborepo update` and `roborepo delivery post-merge`. Both can apply new permissions or run
  commands a repo lists, so the hook never approves them.
- Sessions with approval policy `never`. Codex raises no approvals there, so guarded commands that
  write Git data stay blocked, with a message that says so.
- Claude and OpenCode behavior, and a general redesign of permissions (`permva27`).

## Proposed design

### How a guarded command runs

```mermaid
sequenceDiagram
    participant A as Agent
    participant C as Codex
    participant H as Approval hook
    participant R as roborepo command
    A->>C: requests escalation for "roborepo delivery worktree feat/x"
    C->>H: sends command and its folder
    H->>H: checks exact command, listed operation, trusted repo
    alt every check passes
        H->>C: approves
        C->>R: runs it outside the write limits
        R->>R: validates branch, remote, and folder
        R->>A: returns result
    else any check fails
        H->>C: gives no answer
        C->>A: asks the user, as for any other request
    end
```

### What the hook approves

All of these must hold; otherwise the hook stays silent and Codex's normal approval applies.

1. The command is one bare `roborepo` call made of plain words, where a path may start with `~/`. A
   quote, pipe, chain, expansion, redirection, or variable fails this test. `roborepo plans archive`
   takes its reason as text, so a reason of several words needs quotes and gets the normal prompt. So
   does a `delivery commit` path with spaces, brackets, or parentheses, such as `app/[id]/page.tsx`.
2. Its operation belongs to `plan-store-commands`, `plan-lifecycle`, or `guarded-delivery` in
   `manifests/inventory/agent-permissions.json`. The Codex provider and the hook each hold this
   three-item list, and a check keeps them equal. `roborepo plans repair` is the one exception and gets
   the normal prompt: it takes any folder and writes to the plan store of every repo below it.
3. The user's own settings (`~/.roborepo/command-overrides.json`) have not changed that behavior to ask
   or deny, and hold no ask or deny command rule that matches the call.
4. The command's folder and the session's folder belong to the same repo, linked worktrees included.
   Codex passes the first as `cwd` in the hook's input and starts the hook in the second (seen on
   0.175.0 with a command aimed at another repo). If either is missing, the hook stays silent. A linked
   worktree counts only when the Git common folder lists it, because its `.git` file is only a pointer.
   The plan store worktree does not count, because no session should be rooted there.
5. Codex lists that repo's primary checkout as `trusted` in `~/.codex/config.toml`, which sandboxed
   commands cannot write.
6. The repo's worktree folder is inside `~/.worktrees`, or is one the user confirmed on the portal's
   Home page. A folder named only by `plans-config.json` or by a command flag gets the normal prompt.

Condition 6 cannot cover `plans init` in a fresh clone: the folder comes from the remote plans branch,
which the command fetches after approval. So under Codex, `plans init` checks the fetched folder by the
same rule before it creates the worktree, and otherwise stops and gives the user the command to run. The
fetched plans branch stays, and a later run reuses it.

The hook reads its policy from the installed hook snapshot (`~/.roborepo/hook-snapshot`), as today, so
editing a checkout cannot change what it approves. Conditions 4 and 6 reuse code already in that
snapshot: `repositoryGitDirs` in `modules/plan-suite/plan-store.mjs`, `linkedWorktrees` in
`modules/repositories/worktree-inventory.mjs`, and `resolveWorktreeFolder` in
`modules/repositories/worktree-folder.mjs`. The Claude worktree hook
(`globals/harnesses/claude/hooks/`) already loads the last one this way. If a module cannot be loaded,
the hook stays silent.

### Changes to the profile

| Today | After |
| --- | --- |
| Grants for one repo's `.git`, plan store, and worktree folder | None |
| Extra folders from `plans-config.json` | None |
| `allow` rules for the guarded commands | No rule, so an escalation request reaches the hook |
| `allow` rule for `git push` when the agent has its own identity | No rule. The hook still approves only a push the guard verified |
| `allow` rule for raw `git add` and `git commit` | No rule. Sandboxed, they behave as today; escalated, they now ask the user instead of failing |
| Output depends on the folder `update` ran in | Same output from every folder, so `doctor` can compare it |

The fixed grants under `~/.roborepo` stay, because they name no repo: the scratch folder today, and the
delivery record folders that [[f0jwe76j]] adds.

Older installs copied RoboRepo's rules into `~/.codex/rules/default.rules`, and an install step
(`scripts/cli/codex-rules-migration.mjs`) removes every line there that RoboRepo still ships. Rules that
stop shipping would be missed, so the step also gets a fixed list of the retired lines.

Codex's own "always allow" choice writes an `allow` rule to the same file. The install step
removes one identical to a retired rule, after a backup, and leaves the user's other lines alone. By cause 3, such a rule for a guarded command or `git push` turns escalation
off for it. `doctor` and the blocked message therefore name the exact line for the user to remove.

Without an escalation request a guarded command still runs, sandboxed, and stops at the preflight.

### Preflight and messages

Guarded commands that write check the Git common folder, plan store, and worktree folder first. Node's
`fs.accessSync` reports the sandbox's refusal as `EPERM` on macOS, so the check writes nothing. It treats
`EACCES` and `EROFS` the same way, and for a folder that does not exist yet it checks the nearest parent
that does. The check lives in `modules/repositories/` and returns the blocked paths. Each harness provider may name the
environment variable its commands carry and supply the advice, so shared code holds no Codex-specific
text. Codex sets `CODEX_THREAD_ID` for its commands. With no match, the message is generic.

The sandbox flag `CODEX_SANDBOX` stays set in an approved command, so it cannot show whether approval
was given. The message therefore covers both cases: rerun with escalation, and if that run is blocked
too, tell the user which folder to fix.

Under Codex only, a command that contacts a remote also checks two things before changing anything:

- whether the remote uses SSH while the `read-secrets` behavior hides `~/.ssh`;
- `CODEX_SANDBOX_NETWORK_DISABLED`, which Codex set whenever the profile's network was off.

What a failed check does depends on whether the command is useful without the remote:

| Command | Network off, or SSH hidden | Git folder not writable |
| --- | --- | --- |
| `plans init`, and `delivery` commands that contact a remote | Stops before changing anything | Stops before changing anything |
| `plans` commands that change a plan (`save`, `promote`, `start`, and the rest) | Commits locally and reports `synchronized: false` with the reason, as today, so a plan run continues offline | Stops before changing anything |
| `plans show` and other reads | Prints the local copy and says it was not synchronized, as today | The same |

`delivery commit` gets no remote check: when the default branch is not recorded locally, it asks the remote, and if that fails it refuses with nothing changed and names `roborepo delivery fetch`, whose own check gives the network or SSH message.

A host missing from the profile's allowed list shows only when the connection fails, so that message
reports what had already changed.

```text
Blocked by the Codex sandbox. Nothing was changed.
Repo:     example-app (~/projects/example-app)
Blocked:  .git/refs, .git/worktrees, ~/.worktrees/example-app
Next:     Agent: run this exact command again with require_escalated. RoboRepo approves it.
```

`Next` names the smallest step that works:

| Situation | Who acts | Next step |
| --- | --- | --- |
| Repo trusted, not yet escalated | Agent | Rerun with escalation. For `plans repair`, the message says Codex will ask the user instead of "RoboRepo approves it" |
| Network off in the profile | User | For GitHub, turn on the GitHub agent identity, which opens only GitHub's hosts. For another host, the Config panel's online switch works but opens every host to every Codex command |
| Remote uses SSH | User | Switch the remote to HTTPS, or run the one command shown |
| Repo not trusted in Codex | User | Trust the repo in Codex |
| An "always allow" rule covers the command | User | Remove the named line from `default.rules` |
| Hook not yet approved in Codex, or approvals off | User | Approve the hook, or run the one command shown |
| Still blocked after escalation | User | Fix the named folder's ownership or permissions |

With `--json`, the same facts appear under one stable error code.

### Working in a feature worktree

Codex edits in a session rooted in the worktree, where Codex already allows writes. After
creating a worktree, the command prints how to open it. No grant is needed, and repos stay isolated.

### Commits

Codex keeps `.git` read-only, so commits need an approved command. This plan adds
`roborepo delivery commit --message-file <file> -- <paths>`. The message comes from a file because
the hook refuses quoted text, as `roborepo delivery pr-body` already does. It takes
explicit paths, deleted files included, and commits only those. It runs through the hardened Git runner
(`modules/repositories/git-exec.mjs`) with `keepAgentGitConfig`, which keeps the agent's identity.

| Case | What the command does |
| --- | --- |
| Protected branch, the plans branch, or a detached HEAD | Refuses. The protected names are the ones the push guard uses: `main`, `master`, the remote's default, and `ROBOREPO_PROTECTED_BRANCHES`. The remote is the branch's upstream remote, or `origin` without one |
| The remote's default branch is not recorded locally | Asks the remote with `remoteDefaultBranch` (`modules/delivery/operations.mjs`), and refuses when it cannot answer. A repo with no remote uses the fixed names alone |
| A path outside the checkout, or one holding a credential file | Refuses |
| Changes already staged on other paths | Leaves them staged and out of the commit |
| A merge or rebase in progress | Refuses, because Git cannot commit part of a merge. `roborepo plans sync-base --continue` finishes a plan's merge; any other is a raw `git commit` the user approves |
| A path whose Git filter is set in the repo's own config, even when a global config sets it too, such as Git LFS installed with `--local` | Refuses. The runner turns such filters off, so the commit would store the unfiltered file |
| The repo has commit hooks | Commits. The runner skips the repo's hooks, so the command names each skipped hook and prints the `git hook run` line that runs it inside the sandbox first |

The command joins `guarded-delivery`, so Claude and OpenCode may run it too. Nothing tells them to:
raw `git commit` keeps working there.

### Folder deletion and credential files

Two credential patterns have a wildcard in the filename: `*.pem` and `.env.*.local`. Each one, and
every other spelling of `*.pem` tried, blocked folder deletion and renaming. Exact names did not, and
a wildcard limited to one folder blocked deletion only there. Codex therefore gets:

- exact names everywhere for common keys and env files (`key.pem`, `privkey.pem`,
  `.env.production.local`, and similar). `cert.pem` is left out: it is the usual name of the public
  certificate bundles that `curl` and `npm` read;
- the `*.pem` wildcard only in `~/Downloads` and `~/Desktop`. `~/Documents` is left out because people
  keep repos there, and folders under a wildcard cannot be deleted.

The replacement lives in `scripts/harnesses/codex/credential-permissions.mjs`. The shared list in
`agent-permissions.json` stays as it is, so Claude's protection does not change. A pattern added there
later with a wildcard in the filename and no Codex replacement fails the render check.

**This leaves unusually named files inside a project readable**, such as `my-server.pem` or
`.env.preview.local`. The user accepted this (see Decision log).

Separately, `plans init` treats a leftover temp folder as harmless and reports the real result, so it
works whichever patterns are in place.

## Relationship to other plans

| Plan | State | What it means here |
| --- | --- | --- |
| GitHub Integration Part 02: Agents Watch and Fix Their Own Pull Requests on Any Harness ([[f0jwe76j]]) | In review, not merged | Not a dependency. It adds three `guarded-delivery` commands, which the hook then approves with no extra code, and fixed write grants for its records, which stay. Both plans edit `scripts/harnesses/codex/index.mjs`, so whichever merges second rebases. If it lands first, `delivery commit` uses its `modules/delivery/protected-branches.mjs` |
| Store plans on a dedicated Git branch ([[pvgx8oh7]]) | Completed | This plan replaces its Codex grants, and with them its decision that Codex follows the repo `update` ran in. Its offline rule, commit locally and report not synchronized, stays |
| Guarded Delivery and Dev Commands ([[w4n8tq2d]]) | Backlog | New `guarded-delivery` commands are approved automatically. Its planned `dev-helpers` behavior is not: adding it to the hook's list is that plan's choice |
| Start a delivery worktree from a named base branch ([[r7zlk6zh]]) | Backlog | It relies on the Codex `allow` rule removed here. Its `--base` flag still works, because the hook matches the operation, not its arguments |
| Security audit, deferred areas ([[x29i67oz]]) | Backlog | Its area 2 audits the plan store grant deleted here, so that area closes when this lands |
| Keep local agent work within useful boundaries, Part 3 ([[8bjltk2n]]) | Backlog | No conflict: host networking stays as restricted as today |

## Alternatives considered

| Option | Result | Why not chosen |
| --- | --- | --- |
| Paths relative to the open folder | Work in a primary checkout | In a linked worktree `.git` is a file, the sandbox fails to start, and every command fails |
| `.codex/config.toml` in each repo | Supported by Codex, trusted repos only | Every worktree needs its own file, and an agent could write a sibling worktree's file to widen a later session |
| A profile per session | Codex has `--profile` | RoboRepo does not start desktop sessions, so it cannot choose one |
| Grants for every managed repo | Smallest change; works for concurrent sessions | Any session could write every managed repo's Git data. The plan that added the store's grants (`pvgx8oh7`) rejected this because it widens the sandbox |
| Rerun `roborepo update` on each switch | No code | Breaks the other open session, which is the reported problem |

No supported way to add grants to a running session was found. Codex 0.175.0 has a
`request_permissions_tool` feature, but it is unfinished and off.

## Security assessment

| Boundary | Effect |
| --- | --- |
| Git data of other repos | **Stronger.** No standing grant; today one repo's `.git` is open to every session. A command aimed at another repo gets the normal prompt |
| Protected branches inside the sandbox | **Stronger.** All of `.git` is read-only, not only protected refs |
| Protected branches in an approved command | **Different.** An approved command can write any file, so its own checks and the push guards protect `main`, not the sandbox. `update-main` and `wrap-up` then run without a prompt on Codex, as on Claude: the first fast-forwards the local base branch, and the second removes a worktree and branches it proved merged. A test moved `main` this way with raw `git update-ref`, which the hook must never approve |
| Credential files | Still unreadable in approved commands (tested). Changes as the Decision log records: unusual names inside projects become readable |
| Repo-controlled settings | **Stronger.** No repo file feeds the profile |
| Repo-controlled programs | Git filters, hooks, and helpers named in local config are disabled by the Git runner, which every guarded command uses once step 2 moves the last plan read onto it. Its documented limit stays: config rewritten between its check and the Git call |
| Worktree location | `plans-config.json` can name any folder, so the hook approves only the locations in condition 6, and `plans init` rechecks the folder it fetched |
| Network | Unchanged. The plan never turns it on; the advice names the narrower choice first |
| Which `roborepo` runs | The shell finds it through `PATH`. An agent could replace it only if `PATH` already includes a folder the agent can write |
| RoboRepo development checkouts | **Weaker.** `roborepo` runs the working tree, so an agent editing RoboRepo could change a command and then have it approved. `docs/internal/root-domains.md` accepts this limit for Claude; this extends it to Codex |

## Implementation plan

### 1. Fix the standalone `plans init` bug

- [x] Add a failing check in which the scaffold's temp folder cannot be removed.
- [x] Make cleanup in `createRemoteBranch` unable to replace a success or the original Git error.
- [x] Confirm a retry after a partial first run connects to the existing branch.

### 2. Approve guarded commands

- [x] Add a native check that pins the two folders Codex gives the hook, since condition 4 rests on it.
- [x] Extend `permission-check.mjs` with the six conditions, using the snapshot modules named above. No
      TOML parser is in the snapshot, so read trust with a small line reader, from `CODEX_HOME` when it
      is set, and stay silent on any entry it cannot read.
- [x] Stop rendering Codex `allow` rules for the three behaviors, `git push`, and `commit-code`, in
      `renderCodexRules` (`scripts/harnesses/permissions-render.mjs`). Leave `ask` and `deny` rules and
      other harnesses unchanged. Re-render `generated/codex/` with
      `node scripts/build/render-agent-permissions.mjs`.
- [x] Give `codex-rules-migration.mjs` the fixed list of retired rule lines, and test an upgrade from a
      `default.rules` that still holds them.
- [x] Rename the hook's label in `globals/harnesses/codex/hooks-codex.json` from "verified push approval"
      to "verified command approval", with its description, and re-render `generated/codex/hooks.json`.
      The label is part of the definition the user trusts, so Codex asks them to review the hook's wider
      power.
- [x] Move `git()` in `modules/plan-suite/index.mjs` to `runGitProcessSync`. It is the one plan read that
      skips the hardened Git runner, and it now runs outside the write limits.
- [x] Change the checks that expect the old rules or label: `agent-permission-defaults-check.mjs`,
      `codex-command-permission-check.mjs`, `github-agent-identity-render-check.mjs`,
      `github-agent-identity-package-check.mjs`, and `shared-target-rows-check.mjs`.
- [x] Make `plans init` check the fetched worktree folder before creating the worktree, when the Codex
      provider's environment variable shows Codex is running it.
- [x] Report "always allow" rules that cover these commands in `doctor`.

### 3. Report blocked commands

- [x] Add the shared access check in `modules/repositories/` and the advice in the Codex provider, with
      the text and JSON forms above.
- [x] Keep the offline behavior of the `plans` commands as the table above states.
- [x] Replace the advice in `modules/delivery/operations.mjs` to run `roborepo update`.

### 4. Commit and edit in a worktree

- [x] Add `roborepo delivery commit` in its own module under `modules/delivery/`, with the refusals above,
      its wiring in `scripts/cli/delivery.mjs`, its definition in
      `manifests/platform/cli/command-definitions/delivery/`, and its `guarded-delivery` entry. Read the
      message file with the guarded reader `pr-body` uses (`scripts/cli/guarded-file.mjs`).
- [x] Print how to open the new worktree as a session after `roborepo delivery worktree`.

### 5. Remove the per-repo profile

- [x] Delete `delivery-grants.mjs` and `plans-store-grants.mjs` from `scripts/harnesses/codex/`, with
      the `writablePaths` and `readOnlyPaths` adapter methods, their handling in
      `scripts/cli/permissions-render.mjs`, the renderer's `readOnlyPaths` option, and
      `codex-plans-store-grants-check.mjs` with its entry in `scripts/test/check-groups.json`. No other
      provider defines either method. Keep the renderer's `writablePaths`, which carries the fixed
      `~/.roborepo` grants.
- [x] Have the Codex adapter's `trustWorktreeFolder` return no folders. With the two methods above
      gone, `rendersPerRepository` then treats Codex as folder-independent and `doctor` compares it.
      Keep `scripts/harnesses/permission-workspace-roots.mjs`, the default for other harnesses.
- [x] Test that an update removes grants an older version wrote and keeps the user's own lines. The
      renderer already replaces the tables it owns.

### 6. Apply the credential decision

- [x] Render the chosen Codex patterns, and test each remaining pattern for folder deletion. Update
      `codex-credential-projection-check.mjs` and `codex-credential-enforcement-check.mjs`, which pin
      today's list.
- [x] State the Codex difference in the Config panel's credential row.

### 7. Update agent instructions

- [x] Rewrite `globals/system/rules/codex/90-codex-specific.md`: request escalation for guarded
      commands, work in the worktree, use `roborepo delivery commit`.
- [x] Remove the "run `roborepo update` from this repository" step from `plan-suite-init`. A search of the
      other plan skills and the shared rules found no second copy. Re-render `generated/codex/AGENTS.md`, and
      update the checks that pin the old text: `agent-workflow-rules-check.mjs` and
      `plan-suite-skills-check.mjs`.

All steps ship in one pull request; steps 2 to 5 and 7 must not be split. Removing grants before the hook approves commands would break the
repo that works today, and the current Codex rule tells agents not to escalate.

## Validation

Deterministic checks run in CI. Native checks need a real Codex binary and follow
`scripts/test/codex-credential-enforcement-check.mjs`: they use a throwaway Codex home and repos, and
exit as unavailable where the sandbox cannot run. Fetches and store pushes use local remotes with
`ROBOREPO_ALLOW_LOCAL_GIT_REMOTES=1`. The push guard refuses local destinations, so the feature push
needs a disposable hosted repo and runs by hand, not in CI; the guard's decision is tested without one. A local stand-in for the model
requests each command, so no account is needed.

| Scenario | Expected | Kind |
| --- | --- | --- |
| Two repos, one install | Guarded commands pass in both with no update between | Native |
| Two sessions at once | Both create a worktree; neither sandbox can write the other's `.git` | Native |
| Repo without a plan store | First `plans init` reports `created`; plans can be saved | Native |
| Repo with a plan store | Reconnects, saves, and moves a plan | Native |
| Session rooted in a linked worktree | Fetch, commit, and feature push pass | Native |
| Protected branches: `main`, `master`, remote default, configured | Commit and push refused, sandboxed and approved | Both |
| Private repo without rulesets | The local guards alone refuse the same writes | Both |
| Reported reproduction: profile last rendered in another repo, then `plans init` and `delivery worktree` in a fresh repo | Both pass | Native |
| Hook refusals: chained or quoted command, raw `git`, `update`, `post-merge`, `plans repair`, untrusted repo, another repo's folder, a `.git` file pointing at a repo that does not list it, unconfirmed worktree folder, personal ask or deny, missing snapshot module | No approval | Deterministic |
| Raw `git commit` with escalation | Codex asks the user; the hook does not approve it | Native |
| `delivery commit`: each refusal in its table, a deleted file, and other paths already staged | Refused, or only the named paths committed | Deterministic |
| `plans save` with the network off | Commits locally, exits 0, reports `synchronized: false` | Both |
| "Always allow" rule present | `doctor` and the blocked message name it | Both |
| Symlinked repo path, shared Git folder | Trust resolves to the real primary checkout | Deterministic |
| Reftable repo | Clear refusal or success, never a partial write | Both |
| Repo config naming programs or a wide worktree folder, also when fetched by `plans init` | Programs do not run; the folder is not used without the user | Deterministic |
| Install, update from the old profile, rerun, removal | Old grants go, user lines stay, rerun changes nothing | Deterministic |
| SSH remote from Claude or a person's terminal | Not refused by the new check | Deterministic |
| Interrupted init, offline remote, network off, SSH remote, blocked preflight | Repo and config unchanged, or a retry completes | Both |
| Credential files, sandboxed and approved | Every listed pattern unreadable; folders can be deleted | Native |

Also run `bash scripts/doctor.sh --quiet`, `npm run check:prose`, and the callers' checks:
`agent-permission-defaults`, `codex-command-permission`, `codex-credential-projection`,
`codex-permissions-foreign-lines`, `hook-policy-snapshot`, `plan-store`, `delivery-operations`,
`delivery-worktree`, `delivery-synthetic-provider`, `github-agent-identity`, `shared-target-rows`,
`agent-workflow-rules`, and `plan-suite-skills`, each with
`node scripts/test/run-checks.mjs --filter <name>`. CI runs the full gate.

### Still unverified

- **Hosted remotes:** approved fetches and store pushes were run against local remotes only. A network
  connection from an approved command was tested separately.
- **SSH remotes:** the expected failure follows from the credential rules and was not run.
- **Linux:** cause 2 and the approval flow were tested only on macOS.
- **Desktop app:** the approval flow was tested through `codex exec`.
- **Worktree removal:** `roborepo delivery wrap-up` has not been run as an approved command.
- **Automatic approval review:** Codex's source runs hooks before a reviewer; this was not run.

## Risks

| Risk | Response |
| --- | --- |
| The agent does not request escalation | The preflight gives the exact retry; the Codex rule says to request it first |
| Codex changes hook or escalation behavior | Native checks record the Codex version, and a silent hook falls back to asking the user |
| Codex asks the user to review the relabelled hook after an update | Intended: the hook gains power, so the user should see it. The update report says so. Until it is reviewed, guarded commands and pushes ask the user |
| A guarded command has a flaw its sandbox used to contain | Only listed operations qualify, each with refusal tests for an unsafe target |

## Decision log

The user chose each of these on 2026-12-19:

| Decision | Choice | Alternative not taken |
| --- | --- | --- |
| How guarded commands get access | The approval hook approves them | Standing grants for every managed repo: less code, but any session could write any managed repo's Git data |
| How Codex edits files in a feature worktree | A session opened in the worktree, one extra step after creating it | One session, with every managed repo's worktree folder writable to every Codex session |
| How Codex commits | A new `roborepo delivery commit` | Approving literal `git add` and `git commit`, which relies on checking raw Git arguments in the hook |
| Which credential patterns Codex uses | Exact names everywhere, plus `*.pem` in personal folders. Unusual names inside projects become readable | Keeping both wildcards, which leaves Codex on macOS unable to delete or rename folders |

Settled while checking the plan against the code on 2026-12-19, each open to change:

| Default | Why |
| --- | --- |
| Raw `git add` and `git commit` lose their Codex `allow` rule | With the rule, escalation is ignored and not even the user can approve a commit. Without it, sandboxed runs behave the same |
| The `*.pem` wildcard covers `~/Downloads` and `~/Desktop` only | It blocks folder deletion wherever it applies, and repos often live in `~/Documents` |
| `delivery commit` refuses files with a repo-only Git filter | Committing them would store the wrong content without a warning |
| `plans repair` is never approved by the hook | It writes to every repo below the folder it is given |
| The hook's label changes, so Codex asks for one review | The hook gains power the user has not seen |
| Plan changes still commit locally when the network is off | A plan run in Codex must be able to continue offline |

Made during implementation on 2026-12-20, each open to change:

| Decision | Alternatives considered | Why this one |
| --- | --- | --- |
| The approval decision lives in a new platform module, `modules/repositories/command-approval.mjs`, which the hook loads from the snapshot | Writing it inside the Codex hook | Names no harness, so another harness's hook can reuse it; the snapshot already carries `modules/repositories` |
| Escalation advice comes from a new optional `sandbox` adapter group (`commandEnvironment`, `remoteBlock`, `advice`) | A Codex branch in the preflight | Platform code never names a harness |
| The network and SSH checks run only for commands that move Git data (`delivery fetch`, `worktree`, `update-main`, `wrap-up`, `plans init`) | Every command that contacts a host, `gh` calls included | `gh` reaches GitHub over HTTPS through the agent identity's allowed hosts, and its own error is already clear |
| A remote on this machine (a path or `file:` URL) skips the network and SSH checks | Treating every remote alike | It needs no network; found by the native check |
| `plans init` checks the fetched worktree folder only when no `--worktree-root` is given | Checking it always | The hook never approves a folder flag, so a run with one was approved by the user |
| A personal deny rule makes the hook answer deny | Staying silent | Silence would let Codex ask the user, who already said no |
| `plans repair` gets the blocked message too, saying Codex asks the user; the trust step is skipped for commands the hook never approves | No preflight for repair | A blocked repair otherwise fails partway with a bare Git error |
| `*.pem` becomes `key.pem`, `privkey.pem`, `private.pem`, `private-key.pem`, `private_key.pem`, `server.key.pem`, `server-key.pem`, `client-key.pem`, `id_rsa.pem`, `id_ed25519.pem`; `.env.*.local` becomes the four environment names already in the list | A shorter or longer list | The common names for private keys; `cert.pem` stays out as a public bundle |
| A filename wildcard with no Codex replacement is rendered as written, and the projection check fails on one in the shipped manifest | Refusing to render | A personal pattern must not break an update; protection wins over folder deletion |
| A provider states how it renders a row differently through `safeguards.describe(rows).notes`, shown as the row's harness note | A new adapter method | The row already shows per-harness notes from the safeguard floor |
| `delivery worktree` prints a `Next:` line naming the folder to open as a session | Printing a harness command | Platform output names no harness |

The user chose these on 2026-12-22, during review:

| Decision | Choice | Alternative not taken |
| --- | --- | --- |
| How Codex credential globs render on Linux, where Codex refuses a root-anchored glob (`/**/.env`) and starts no session | Per platform: Linux gets each root-anchored pattern under `~/**/` and `/tmp/**/`; macOS keeps the root pattern; the committed generated profile is the macOS render | Home and `/tmp` on every platform, which narrows macOS coverage; home only everywhere, which also leaves `/tmp` readable |
| Where the Linux fix lands | In this plan's pull request, as a review fix: it is the plan's own Linux check failing in the plan's own credential code | A separate pull request after this one merges |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | Remove the grant methods; describe the access check |
| `docs/internal/hooks-internals.md`, `docs/user/reference/codex-hooks.md` | What the approval hook approves and refuses, its new label, and which old rules an install removes |
| `docs/internal/harnesses-explained.md`, `docs/internal/config-panel-internals.md` | The profile no longer depends on a repo |
| `docs/internal/testing.md`, `docs/user/reference/architecture.md` | The new native checks; which Codex rules are rendered |
| `docs/internal/root-domains.md` | The development-checkout limit now covers Codex |
| `docs/user/reference/config-control-panel.md` | Codex credential patterns |
| `docs/user/reference/repositories.md` | It says Codex can create worktrees only in the repo you last updated from |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | How a Codex plan save reaches the remote |
| `docs/user/reference/roborepo-cli.md` | `roborepo delivery commit` and the blocked message |
| `local/skills/roborepo-development/SKILL.md` | Codex steps under "Letting agents run an action without approval" |

## Review

### Findings

- [x] `plans init --repo-name` names a folder but the hook approved it, and a name like `../x` left
      the worktree root — fixed (d849d3ee)
- [x] The fetch error in shared delivery code named Codex — fixed (d849d3ee)
- [x] No check covered a reftable repo — fixed (d849d3ee)
- [x] The Linux and SSH `## Not tested` reasons did not hold — fixed (d849d3ee)
- [x] `delivery commit` given a folder did not check the files under it for credentials — fixed (54546c1f)
- [x] The blocked message for `delivery commit` dropped the paths from the command it shows — fixed (54546c1f)
- [x] `plans init` with a folder flag was told the hook approves it — fixed (54546c1f)
- [x] `delivery commit` passed paths to Git as pathspecs, so `:` or a glob committed more than named, past the credential check — fixed (70795569)
- [x] `delivery commit` given a tracked folder left its new files out — fixed (70795569)
- [x] The Codex hooks reference left out the worktree-folder condition — fixed (70795569)
- [x] The commit message reader kept its own copy of the PR body folders, without Windows — fixed (85692732)
- [x] The Config panel reference still described per-repo Codex grants — fixed (2877bca7)
- [x] The provider interface doc left the delivery record folders out of the Codex profile's grants — fixed (c924c257)
- [x] `delivery commit` committed a named symlink's target instead of the link — fixed (e26e1d6c)
- [x] The blocked message promised the hook's approval for a command whose words need quoting (a path with a space, brackets, or a comma), which the hook refuses — fixed in review (3b1e5ef9)
- [x] The repo-filter refusal, its comments, and the CLI reference said the filter was set "only" in the repo, though one also set globally is refused too — fixed in review (ffae7b95)
- [x] On Linux, Codex refused the profile's root-anchored credential globs and started no session — fixed in review by rendering them under `~` and `/tmp` on Linux, the user's choice (6d82cbba)
- [x] The drift and package-install checks, and the live render characterization, expected the macOS render, so they failed on Linux — fixed in review (06f1fb65, 01f9e9cd)

### Verification

- Validation pass 1 at 0a9b8647 (fresh-context subagent): 4 actionable `fix` findings, no blocking
- Validation pass 2 at d849d3ee (fresh-context subagent): 3 actionable `fix` findings, no blocking
- Validation pass 3 at 54546c1f (fresh-context subagent): 1 blocking and 2 actionable `fix` findings
- Validation pass 4 at ef216775 (fresh-context subagent): 1 actionable `fix` finding and 3 notes, all fixed
- Validation pass 5 at 85692732 (fresh-context subagent): 1 actionable `fix` finding and 1 note, both fixed
- Validation pass 6 at 2877bca7 (fresh-context subagent): 1 actionable `fix` finding (a doc), fixed
- Validation pass 7 at c924c257 (fresh-context subagent): 1 actionable `fix` finding, fixed
- Validation pass 8 at e26e1d6c (fresh-context subagent): clean, one optional test note. The loop ended at a clean pass.
- CI passed at c924c257 on ubuntu-latest, macos-latest and windows-installer; at 70795569 `install-drift-check` failed on its fixture, fixed in ef216775.
- CI passed at ffae7b95 on ubuntu-latest, macos-latest and windows-installer
- Review Validator pass 2 at ffae7b95 (fresh-context subagent): clean, two optional notes. The loop ended at a clean pass.
- Review: `roborepo plans sync-base` merged main cleanly at 60110dbb (base 914b72f0)
- At 6d82cbba: `--filter codex-credential-projection`, `agent-permission-defaults`, `install-drift`, `codex-permissions-foreign-lines`, `codex-command-permission`, `github-agent-identity`, `shared-target-rows` passed; `npm run test:clean-machine-permissions-sandbox` passed (Docker, Linux); `bash scripts/doctor.sh --quiet` and `npm run check:prose` passed
- Review Validator pass 3 at 6d82cbba: 2 actionable `fix` findings (Linux test fixtures), fixed; pass 4 at 06f1fb65: 1 blocking `fix` finding (one more Linux fixture), fixed; pass 5 at 01f9e9cd: clean. The loop ended at a clean pass.
- CI at 01f9e9cd: ubuntu-latest and windows-installer passed; macos-latest was cancelled with no steps run and retried once
- Review: `roborepo plans sync-base` merged main cleanly at 0f5b2831 (base cdca76fa); the base change shares no file with this branch
- CI passed at 0f5b2831 on ubuntu-latest, macos-latest (on its one retry; the first attempt got no runner) and windows-installer
- Manual walkthrough: Linux, hosted remote, and wrap-up cleared; the desktop-app check moved to Post-merge checks (the user's choice)

- Review: `roborepo plans sync-base` merged main cleanly at 7ba8ac41 (base 2187a39d)
- Review Validator pass 1 at 7ba8ac41 (fresh-context subagent): 2 actionable `fix` findings, both fixed, and 2 notes
- `node scripts/test/run-checks.mjs --filter sandbox-preflight` and `--filter delivery-commit` passed at ffae7b95; `npm run check:prose` passed
- Absorbing commit: 868fb1ebfc4d7428007c4595bac97f41d4fd4932
- Close: CI on main at 868fb1eb passed on ubuntu-latest, macos-latest (on its one retry; the first attempt got no runner and ran no steps) and windows-installer
- Close: approved commit 0f5b2831, approval fresh (no authored commits after it); `roborepo plans validate` reported no findings
- Close: plan claims checked against the landed code: the per-repo grant modules are gone, the hook label reads "verified command approval" in the source and the render, `modules/delivery/commit.mjs` and the native Codex checks exist, and the Codex rule names `roborepo delivery commit`. The docs in Documentation impact were updated in the reviewed pull request and checked by the review validator passes; no further drift was found at close
- Close: `roborepo delivery post-merge` ran `roborepo update` from merged main; the desktop-app check passed (see Post-merge checks)

### Result
- Status: complete
- Reviewed implementation commit: 0f5b2831ec2cfba05277379ed4e8a7298f7bb7d1
- Base commit: cdca76faaf01cc222c8912a4343bd96c4cbc196f

### Approval
- Decision: approved
- Reviewed implementation commit: 0f5b2831ec2cfba05277379ed4e8a7298f7bb7d1
- Confirmed by: human

## Not tested

- [x] Guarded commands pass in two repos with one install and no update between, a sandboxed run
      stops with the blocked message, `delivery commit` lands, a raw escalated `git commit` is not
      approved, and `plans init` creates a store. — Verified by agent 2026-12-20 at d849d3ee: `node scripts/test/codex-guarded-commands-native-check.mjs` (Codex CLI
      0.175.0) → passed for both repos.
- [x] Codex passes the command's folder as the hook input's `cwd` and starts the hook in the
      session's folder. — Verified by agent 2026-12-20 at 0a9b8647: `node scripts/test/codex-hook-folders-check.mjs`
      → passed.
- [x] Every Codex credential path is unreadable sandboxed, and a workspace folder can be renamed and
      deleted. — Verified by agent 2026-12-20 at 0a9b8647: `node scripts/test/codex-credential-enforcement-check.mjs`
      → passed, both profiles, 59 files each.
- [x] Approved fetch, store push, and feature push against a hosted remote. Steps: in a Codex session
      on a disposable GitHub repo with the GitHub agent identity on, run `roborepo delivery worktree
      feat-x` with escalation, commit with `roborepo delivery commit`, then `git push origin feat-x`.
      Expected: no prompt for the worktree and commit, and the push goes through the push guard.
      Needs a person: the push guard refuses an agent's push to a local remote, and a hosted test
      repo with the bot's access must be created by the user. — Run by the user 2026-12-22 at 01f9e9cd: on the disposable private repo `codethings-agents/roborepo-hosted-check`, `codex exec` (Codex CLI 0.175.0, stand-in model, RoboRepo's profile and rules with the GitHub agent identity on, hook from a seeded snapshot of this checkout). The agent ran the escalated `roborepo delivery worktree`, `roborepo delivery commit` and `roborepo plans init`; the user ran the escalated plain `git push origin feat-hosted-1797952747817`. None prompted (codex exec has no user, so an unapproved command is refused). The agent read the results: worktree created; one commit 82d15b7b; GitHub lists `repo-plans`; the GitHub API reports `feat-hosted-1797952747817` at 82d15b7b, the local tip. A first push run was refused because the test home lacked the pre-push backstop an install puts in `~/.codex/git-hooks`; with it, the guard answered allow.
- [x] An SSH remote under Codex, network on, stops with the SSH message before any change. —
      Verified by agent 2026-12-20 at d849d3ee: `node scripts/test/codex-guarded-commands-native-check.mjs`
      → "Blocked:  the remote, which uses SSH" with a `Next: User:` line, nothing contacted.
- [x] Linux. Steps: on Linux with Codex installed, remove the `process.platform !== "darwin"` gate
      from `codex-guarded-commands-native-check.mjs` and `codex-hook-folders-check.mjs` and run them.
      Expected: both pass. The checks refuse Linux today because the sandbox behavior they assert was
      seen only on macOS. Blocked: no Linux machine with Codex is available to this session, and the
      Docker daemon here is not running; a Linux host or container with Codex would unblock it. — Verified by agent 2026-12-21 at ffae7b95: both checks, gate removed, in a Debian container (Docker, Codex CLI 0.175.0, seccomp and AppArmor unconfined so bubblewrap can make namespaces, `roborepo` linked into `/usr/local/bin` because the login shell resets PATH) → `codex-hook-folders-check` passed; `codex-guarded-commands-native-check` passed for both repos and the SSH stop, first only after its profile's `"/**/…"` credential paths were rewritten by hand, because Codex on Linux refused them and started no session. Rerun at 6d82cbba, after the fix, with RoboRepo's own Linux render and no hand edits → passed for both repos and the SSH stop.
- [x] `roborepo delivery wrap-up` as an approved command. Steps: after a pull request merges, in a
      Codex session in the repo's primary checkout, run `roborepo delivery wrap-up --branch <name>`
      with escalation. Expected: no prompt, and the worktree and branches are removed. Needs a
      person: it needs a merged pull request on a hosted remote. — Run by the user 2026-12-22 at 01f9e9cd: the user merged pull request #1 in the disposable repo `codethings-agents/roborepo-hosted-check` (merge 567c492f); the agent then had `codex exec` (Codex CLI 0.175.0, same fixture as the hosted-remote entry) run the escalated `roborepo delivery wrap-up --branch feat-hosted-1797952747817` in the primary checkout → no prompt; it reported the merge evidence and landing, and removed the worktree and the local branch; the remote branch was already gone; local main at 567c492f. A first run outlived the stand-in model's 10-second wait and was cut off after updating main; rerun with a longer wait, it finished as above.

## Post-merge checks

- [x] In the Codex desktop app, after the merged `roborepo update`: Settings → Hooks asks once to review the relabelled
      "Verified command approval" hook; after the review, in a trusted repo other than RoboRepo, the agent runs
      `roborepo delivery worktree <name>` with escalation. Expected: one hook review, then the command succeeds with no
      prompt, and no update ran in that repo. Needs the merge: the machine's hook and profile are installed from the
      merged base, and `roborepo update` from this branch's worktree refuses while the global `roborepo` command
      belongs to the primary checkout (moved here from Not tested on 2026-12-22, the user's choice, rather than
      re-pointing that command). Remove the worktree and branch it creates afterwards. — Run by the user 2026-12-22 at 868fb1eb: after `roborepo delivery post-merge` ran `roborepo update`, Settings → Hooks asked once to review the hook, and the user trusted it. In a new Codex desktop session (CLI 0.179.0) in `youtube-playlist-sync`, a trusted repo with no update run there, the agent ran `roborepo delivery worktree hook-check-1` with escalation → no prompt, exit 0, "Created worktree …/youtube-playlist-sync/hook-check-1". The agent read the session log (no approval event) and the repo (worktree at origin/main, no commits), then removed the worktree and branch. Two earlier tries prompted because Codex had opened folders that are not Git repos (`~/projects/horizon-manager`, empty, and `~/Documents/ChatGPT/diff-notes`), where the hook gives no answer by design.
