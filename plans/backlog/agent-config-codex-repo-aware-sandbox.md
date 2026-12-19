---
id: jwm5udx3
next_action: Answer the four open questions (approval approach, editing worktree files, commits, credential patterns), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: ["ia1q1z9", "4zyo2woj", "qqiklnvo", "w4n8tq2d", "permva27", "8bjltk2n"]
reviewed_commit: 7033bbf3b732ba29e83809bf4ee87d265c107bbf
worktree:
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
- Approving raw `git` commands beyond the verified push that exists today.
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
   quote, pipe, chain, expansion, redirection, or variable fails this test.
2. Its operation belongs to `plan-store-commands`, `plan-lifecycle`, or `guarded-delivery` in
   `manifests/inventory/agent-permissions.json`. The Codex provider and the hook each hold this
   three-item list, and a check keeps them equal.
3. The user's own settings have not changed that behavior to ask or deny.
4. The command's folder and the session's folder belong to the same repo, linked worktrees included.
   Codex passes the first as `cwd` in the hook's input and starts the hook in the second (seen on
   0.175.0 with a command aimed at another repo). If either is missing, the hook stays silent.
5. Codex lists that repo's primary checkout as `trusted` in `~/.codex/config.toml`, which sandboxed
   commands cannot write.
6. The repo's worktree folder is inside `~/.worktrees`, or is one the user confirmed on the portal's
   Home page. A folder named only by `plans-config.json` or by a command flag gets the normal prompt.

Condition 6 cannot cover `plans init` in a fresh clone: the folder comes from the remote plans branch,
which the command fetches after approval. So `plans init` run by an agent checks the fetched folder by
the same rule before it creates anything, and otherwise stops and gives the user the command to run.

The hook reads its policy from the installed hook snapshot, as today, so editing a checkout cannot
change what it approves.

### Changes to the profile

| Today | After |
| --- | --- |
| Grants for one repo's `.git`, plan store, and worktree folder | None |
| Extra folders from `plans-config.json` | None |
| `allow` rules for the guarded commands | No rule, so an escalation request reaches the hook |
| `allow` rule for `git push` when the agent has its own identity | No rule. The hook still approves only a push the guard verified |
| Output depends on the folder `update` ran in | Same output from every folder, so `doctor` can compare it |

Codex's own "always allow" choice writes an `allow` rule to `~/.codex/rules/default.rules`, a file
RoboRepo never edits. By cause 3, such a rule for a guarded command or `git push` turns escalation
off for it. `doctor` and the blocked message therefore name the exact line for the user to remove.

Without an escalation request a guarded command still runs, sandboxed, and stops at the preflight.

### Preflight and messages

Guarded commands that write check the Git common folder, plan store, and worktree folder first. Node's
`fs.accessSync` reports the sandbox's refusal as `EPERM`, so the check writes nothing. The check lives
in `modules/repositories/` and returns the blocked paths. Each harness provider may name the
environment variable its commands carry and supply the advice, so shared code holds no Codex-specific
text. Codex sets `CODEX_THREAD_ID` for its commands. With no match, the message is generic.

The sandbox flag `CODEX_SANDBOX` stays set in an approved command, so it cannot show whether approval
was given. The message therefore covers both cases: rerun with escalation, and if that run is blocked
too, tell the user which folder to fix.

Under Codex only, a command that contacts a remote also checks two things before changing anything:
whether the remote uses SSH while the `read-secrets` behavior hides `~/.ssh`, and `CODEX_SANDBOX_NETWORK_DISABLED`, which Codex set whenever the profile's network was off. A
host missing from the profile's allowed list shows only when the connection fails, so that message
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
| Repo trusted, not yet escalated | Agent | Rerun with escalation |
| Network off in the profile | User | For GitHub, turn on the GitHub agent identity, which opens only GitHub's hosts. For another host, the Config panel's online switch works but opens every host to every Codex command |
| Remote uses SSH | User | Switch the remote to HTTPS, or run the one command shown |
| Repo not trusted in Codex | User | Trust the repo in Codex |
| An "always allow" rule covers the command | User | Remove the named line from `default.rules` |
| Hook not yet approved in Codex, or approvals off | User | Approve the hook, or run the one command shown |
| Still blocked after escalation | User | Fix the named folder's ownership or permissions |

With `--json`, the same facts appear under one stable error code.

### Working in a feature worktree

Recommended: edit in a session rooted in the worktree, where Codex already allows writes. After
creating a worktree, the command prints how to open it. No grant is needed, and repos stay isolated.
Open question 2 gives the alternative.

### Commits

Codex keeps `.git` read-only, so commits need an approved command. Recommended: a new
`roborepo delivery commit --message-file <file> -- <paths>`. The message comes from a file because
the hook refuses quoted text, as `roborepo delivery pr-body` already does. It takes
explicit paths, refuses protected branches and a detached HEAD, and commits through the hardened Git
runner (`modules/repositories/git-exec.mjs`), which keeps the agent's identity. That runner skips the
repo's hooks, so the command names each skipped hook and prints the `git hook run` line that runs it
inside the sandbox first.

### Folder deletion and credential files

Two credential patterns have a wildcard in the filename: `*.pem` and `.env.*.local`. Each one, and
every other spelling of `*.pem` tried, blocked folder deletion and renaming. Exact names did not, and
a wildcard limited to one folder blocked deletion only there. Recommended for Codex:

- exact names everywhere for common keys and env files (`key.pem`, `privkey.pem`,
  `.env.production.local`, and similar);
- the `*.pem` wildcard only in personal folders such as `~/Downloads`.

**This leaves unusually named files inside a project readable**, such as `my-server.pem` or
`.env.preview.local`. Open question 4 asks whether to accept that.

Separately, `plans init` treats a leftover temp folder as harmless and reports the real result, so it
works under either answer.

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
| Credential files | Still unreadable in approved commands (tested). Changes only as open question 4 decides |
| Repo-controlled settings | **Stronger.** No repo file feeds the profile |
| Repo-controlled programs | Git filters, hooks, and helpers named in local config are disabled by the Git runner. Its documented limit stays: config rewritten between its check and the Git call |
| Worktree location | `plans-config.json` can name any folder, so the hook approves only the locations in condition 6, and `plans init` rechecks the folder it fetched |
| Network | Unchanged. The plan never turns it on; the advice names the narrower choice first |
| Which `roborepo` runs | The shell finds it through `PATH`. An agent could replace it only if `PATH` already includes a folder the agent can write |
| RoboRepo development checkouts | **Weaker.** `roborepo` runs the working tree, so an agent editing RoboRepo could change a command and then have it approved. `docs/internal/root-domains.md` accepts this limit for Claude; this extends it to Codex |

## Implementation plan

### 1. Fix the standalone `plans init` bug

- [ ] Add a failing check in which the scaffold's temp folder cannot be removed.
- [ ] Make cleanup in `createRemoteBranch` unable to replace a success or the original Git error.
- [ ] Confirm a retry after a partial first run connects to the existing branch.

### 2. Approve guarded commands

- [ ] Add a native check that pins the two folders Codex gives the hook, since condition 4 rests on it.
- [ ] Extend `permission-check.mjs` with the six conditions. It uses only Node built-ins, so read
      trust with a small line reader and refuse any entry it cannot read.
- [ ] Stop rendering Codex `allow` rules for the three behaviors and `git push`; leave other
      harnesses unchanged.
- [ ] Make an agent-run `plans init` check the fetched worktree folder before creating the worktree.
- [ ] Report "always allow" rules that cover these commands in `doctor`.

### 3. Report blocked commands

- [ ] Add the shared access check in `modules/repositories/` and the advice in the Codex provider, with
      the text and JSON forms above.
- [ ] Replace the advice in `modules/delivery/operations.mjs` to run `roborepo update`.

### 4. Commit and edit in a worktree

- [ ] Add `roborepo delivery commit`, its command definition, and its `guarded-delivery` entry.
- [ ] Print how to open the new worktree as a session after `roborepo delivery worktree`.

### 5. Remove the per-repo profile

- [ ] Delete `delivery-grants.mjs` and `plans-store-grants.mjs` from `scripts/harnesses/codex/`, with
      the `writablePaths` and `readOnlyPaths` adapter methods and the tests only they use.
- [ ] Have the Codex adapter's `trustWorktreeFolder` return no folders. With the two methods above
      gone, `rendersPerRepository` then treats Codex as folder-independent and `doctor` compares it.
      Keep `scripts/harnesses/permission-workspace-roots.mjs`, the default for other harnesses.
- [ ] Test that an update removes grants an older version wrote and keeps the user's own lines. The
      renderer already replaces the tables it owns.

### 6. Apply the credential decision

- [ ] Render the chosen Codex patterns, and test each remaining pattern for folder deletion.
- [ ] State the Codex difference in the Config panel's credential row.

### 7. Update agent instructions

- [ ] Rewrite `globals/system/rules/codex/90-codex-specific.md`: request escalation for guarded
      commands, work in the worktree, use `roborepo delivery commit`.
- [ ] Remove the "run `roborepo update` from this repo" step from `plan-suite-init`, and check
      `plan-write`, `plan-execute`, and the delivery rules for the same assumption.

Steps 2 to 5 and 7 ship together. Removing grants before the hook approves commands would break the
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
| Hook refusals: chained or quoted command, raw `git`, `update`, `post-merge`, untrusted repo, another repo's folder, unconfirmed worktree folder, personal ask or deny | No approval | Deterministic |
| "Always allow" rule present | `doctor` and the blocked message name it | Both |
| Symlinked repo path, shared Git folder | Trust resolves to the real primary checkout | Deterministic |
| Reftable repo | Clear refusal or success, never a partial write | Both |
| Repo config naming programs or a wide worktree folder, also when fetched by `plans init` | Programs do not run; the folder is not used without the user | Deterministic |
| Install, update from the old profile, rerun, removal | Old grants go, user lines stay, rerun changes nothing | Deterministic |
| SSH remote from Claude or a person's terminal | Not refused by the new check | Deterministic |
| Interrupted init, offline remote, network off, SSH remote, blocked preflight | Repo and config unchanged, or a retry completes | Both |
| Credential files, sandboxed and approved | Every listed pattern unreadable; folders can be deleted | Native |

Also run the callers' tests and `bash scripts/doctor.sh --quiet`. CI runs the full gate.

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
| Codex asks the user to approve the changed hook after an update | The update report says so; until then commands ask instead of failing silently |
| A guarded command has a flaw its sandbox used to contain | Only listed operations qualify, each with refusal tests for an unsafe target |

## Open questions

1. **How should guarded commands get access?** Recommended: hook approval, as designed. The
   alternative is standing grants for every managed repo, which needs less code but lets any session
   write any managed repo's Git data.
2. **How should Codex edit files in a feature worktree?** Recommended: open a session in the
   worktree; this costs one step after creating it. The alternative keeps one session by making every
   managed repo's worktree folder writable to every Codex session.
3. **How should Codex commit?** Recommended: the new `roborepo delivery commit`. The alternative is
   approving literal `git add` and `git commit`, which adds no command but relies on checking raw Git
   arguments in the hook.
4. **Which credential patterns should Codex use?** Recommended: exact names everywhere plus the
   wildcard in personal folders, which leaves unusual names inside projects readable. The
   alternative keeps every `.pem` and `.env.*.local` file unreadable, and Codex on macOS stays unable to delete or rename folders.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | Remove the grant methods; describe the access check |
| `docs/internal/hooks-internals.md`, `docs/user/reference/codex-hooks.md` | What the approval hook approves and refuses |
| `docs/internal/harnesses-explained.md`, `docs/internal/config-panel-internals.md` | The profile no longer depends on a repo |
| `docs/internal/testing.md`, `docs/user/reference/architecture.md` | The new native checks; which Codex rules are rendered |
| `docs/internal/root-domains.md` | The development-checkout limit now covers Codex |
| `docs/user/reference/config-control-panel.md` | Codex credential patterns |
| `docs/user/reference/roborepo-cli.md` | `roborepo delivery commit` and the blocked message |
| `local/skills/roborepo-development/SKILL.md` | Codex steps under "Letting agents run an action without approval" |

## Post-merge checks

- [ ] In a Codex desktop session on a trusted repo other than RoboRepo, run
      `roborepo delivery worktree <name>` with escalation. Expected: it succeeds with no prompt, and
      no update ran in that repo. Needs the merge: the machine's hook and profile are installed from
      the merged base.
