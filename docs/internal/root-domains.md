# Application, Workspace, and State Roots

## Purpose

RoboRepo keeps three directories apart: the program, your custom content, and this machine's
settings. Knowing which is which tells you what a command reads, what it writes, what survives a
reinstall, and what to carry to a new machine.

## Concept model

| Root | Holds | Owner | Survives reinstall |
| --- | --- | --- | --- |
| `appRoot` | Program: CLI, built-in skills, manifests, portal | RoboRepo | No — replaced |
| `workspaceRoot` | Your skills, commands, MCP servers, package configs, overrides | You | Yes |
| `stateRoot` | This machine's settings: enabled packages, install record, package assets | Machine | Yes, but rebuildable |

The split exists so an upgrade can replace the program without touching your content.

Two terms recur below:

| Term | Meaning |
| --- | --- |
| Package mode | Running from an installed tarball; `appRoot` is read-only |
| Development mode | Running from a Git checkout; `appRoot` is the checkout |

```mermaid
flowchart LR
  APP["appRoot<br/>the program"] -->|reads| CLI["roborepo"]
  CLI -->|reads + writes| WS["workspaceRoot<br/>your content"]
  CLI -->|reads + writes| ST["stateRoot<br/>machine settings"]
```

`appRoot` is immutable at runtime. `setup` and `config apply` leave it byte-identical; they write
only into `workspaceRoot` and `stateRoot`.

## Happy path

Installing and writing your first custom skill:

1. Install the package. `appRoot` is now the npm directory.
2. Run `roborepo setup`. Creates `~/.roborepo` (`stateRoot`) and `~/.roborepo/workspace`
   (`workspaceRoot`).
3. Write a skill to `~/.roborepo/workspace/skills/<name>/SKILL.md`.
4. Run `roborepo config apply`. Reads built-ins from `appRoot` plus your skill from
   `workspaceRoot`, copies the result into `<stateRoot>/skills`, and links it into your harness
   homes.
5. Upgrade later. `appRoot` is replaced; steps 2–3 output is untouched.

Authoring and applying are separate: `workspaceRoot` is where you edit, `<stateRoot>/skills` is what
your agent actually loads.

```mermaid
flowchart LR
  WS["workspaceRoot/skills<br/>you edit here"] -->|"config apply copies"| CACHE["stateRoot/skills"]
  APP["appRoot<br/>built-ins"] -->|"config apply copies"| CACHE
  CACHE -->|"symlink"| CL["~/.claude/skills"]
  CACHE -->|"symlink"| CX["~/.codex/skills"]
```

## Where each root resolves

```sh
roborepo version        # prints mode and all three roots
roborepo workspace status
```

Resolution order, highest precedence first (`scripts/cli/roots.mjs`):

| Root | Override | Otherwise |
| --- | --- | --- |
| `appRoot` | `ROBOREPO_APP_ROOT` | Directory containing the running CLI |
| `stateRoot` | `ROBOREPO_STATE_ROOT` | `~/.roborepo` |
| `workspaceRoot` | `ROBOREPO_WORKSPACE_ROOT`, then the `workspace use` pointer | `<stateRoot>/workspace` |

Mode is detected by looking for `.git` or `local/skills` in `appRoot`. `ROBOREPO_MODE=package` or
`development` forces it.

## Directory contents

```text
~/.roborepo/                 stateRoot
├── app-root.json            where the running app lives
├── config-state/            per-harness applied config
├── hook-snapshot/           the permission manifest and hook-loaded modules installed hooks read
├── install-state.json       which install last wrote to your home dir
├── presets/                 onboarding answers
├── package-runtime/         assets installed by enabled packages, per package id
├── skills/                  applied skills, copied here and linked into harness homes
└── workspace/               workspaceRoot (package mode)
    ├── skills/
    ├── commands/
    ├── mcp/servers.json
    ├── packages/
    ├── overrides/
    └── workspace.json       marks the directory as a workspace
```

Installed hooks read the permission manifest, and the modules they import, from `hook-snapshot/`
and from nowhere else. Hooks run outside the agent's sandbox, and in development mode `appRoot` is a
checkout agents edit, so a hook that read `appRoot` would let an agent's edit change its decisions
with nobody asked. `recordAppRoot` (`scripts/cli/state-paths.mjs`) refreshes the snapshot, called
by `roborepo init`, `roborepo update`, a package enable or disable, and a permission change. Agents
may run `roborepo update`, and `roborepo delivery post-merge`, which runs it after a merge, without a prompt, so the snapshot also records a digest of each policy
file it applied (`applied-policy.json`): the manifest, the hook-loaded modules, the source of the
permission hooks, the hook wiring (`hooks-claude.json`, `hooks-codex.json`), and the pre-rendered
harness config under `generated/` that the installer merges into each harness home, and the GitHub
repo `appRoot`'s `origin` named when the record was first written (`repository`, carried forward on
every refresh). The push guard hook asks before either command, and before `roborepo web`, whose
first run applies the policy too (Codex: refuses it), while those files in `appRoot` differ from the
record, unless they are exactly the files on that repo's default branch. That list comes from GitHub
through the forge's `defaultBranchFiles` (`modules/forge/policy-evidence.mjs`, run from the
snapshot), never from local refs or objects, which an agent can rewrite. Each path under the policy
entries must be present on both sides with the same Git blob id, no file may be a link on either side,
`origin` must still name the recorded repo, and a truncated or failed answer asks. So a merge
updates with no prompt, whether or not it changed the policy, and an agent's edit needs the
developer. `roborepo update` refuses when `origin` names another repo; `--accept-repo` records the new one,
and the hook asks before it. The record keeps
naming that folder until a CLI run from the folder `roborepo` on PATH resolves to (a new install
after a Node upgrade) moves it there, or until the folder is gone; either keeps the approved digests.
A run from any other folder, such as a worktree's `node scripts/cli/main.mjs`, leaves it put.
The check runs once, before the shell call starts, so the hook also stops `delivery post-merge` in one
call with any other command, and `roborepo update` or `roborepo web` in one call with anything but a
`cd`, an output redirect, or a `head`, `tail`, `cat`, or `grep` reading its output: files could
change in the same call, after the check (`cat evil.json > manifests/…`). The check and the copy are two steps: a background
process that swaps the files between them goes unseen until the next update. A hook with no snapshot has no policy: the Claude write-scope hook
defers to the static rules, and the Codex permission hook denies shell commands until
`roborepo update` writes one. `scripts/cli/hook-snapshot.mjs` lists what the snapshot holds.

The snapshot covers the hooks' policy and imports, not the CLI. In development mode `roborepo`
itself runs from the checkout: the telemetry hooks call `roborepo telemetry capture`, and commands
such as `roborepo plans` are allowed and run outside the sandbox (in Codex, after the approval hook
approves their escalation). An agent edit to `scripts/cli` or
to a module the CLI loads therefore runs unsandboxed at the next hook or allowed command. This is
accepted for development installs, where the person at the keyboard is developing RoboRepo; a
package install is not affected, because its `appRoot` is not agent-writable.

## Two entry points, two modes

A machine used for both daily work and RoboRepo development has two copies of the program.

| Invocation | Mode | `appRoot` | `workspaceRoot` |
| --- | --- | --- | --- |
| `roborepo` | package | npm install dir | `~/.roborepo/workspace` |
| `./bin/roborepo` | development | the checkout | `~/.roborepo/workspace` |

Only `appRoot` differs. Both entry points resolve the same `workspaceRoot` and `stateRoot`, so one
machine has one workspace and one set of settings no matter which copy runs.

```mermaid
flowchart TD
  PKG["roborepo<br/>(installed)"] -->|uses| WS["~/.roborepo/workspace"]
  DEV["./bin/roborepo<br/>(checkout)"] -->|uses| WS
  PKG -->|uses| ST["~/.roborepo<br/>settings"]
  DEV -->|uses| ST
```

```console
$ cd <checkout> && ./bin/roborepo workspace status
mode: development
appRoot: <checkout>
workspaceRoot: ~/.roborepo/workspace
stateRoot: ~/.roborepo
workspace.json: ~/.roborepo/workspace/workspace.json
```

Mode still controls what a command may write. `appRoot` is writable in a development checkout, so
built-in source edits and `package dev` for a built-in package require one; in package mode those are
refused. Personal workspace content is unaffected either way.

This assumes `roborepo` resolves to an installed package. It can instead be a symlink into a
checkout, in which case it runs in development mode too — see
[Which code a command actually runs](#which-code-a-command-actually-runs).

## Which code a command actually runs

`bin/roborepo` resolves its own real path, walks up one directory, and executes that copy's CLI. The
command name does not follow your working directory — the location of the executable decides which
code runs.

This matters when a global `roborepo` is a symlink into a checkout rather than an installed package:

```sh
$ ls -l "$(command -v roborepo)"
~/.local/bin/roborepo -> <checkout>/bin/roborepo
```

Every `roborepo` invocation then runs that checkout's code, from anywhere on the machine. Inside a
Git worktree the two entry points diverge:

| Invoked from a worktree | Runs the code in |
| --- | --- |
| `roborepo` | The checkout the symlink points at — **not** the worktree |
| `./bin/roborepo` | The worktree |

```mermaid
flowchart LR
  G["roborepo<br/>(anywhere)"] -->|symlink| MAIN["main checkout<br/>bin/roborepo"]
  W["./bin/roborepo<br/>(inside worktree)"] -->|is| WT["worktree<br/>bin/roborepo"]
  MAIN -->|runs| MC["main's code"]
  WT -->|runs| WC["your branch's code"]
```

So testing a branch requires `./bin/roborepo` from inside that worktree. Typing `roborepo` there
silently exercises the other checkout. This applies to the portal too: the web UI is served by
whichever CLI process started it, so `roborepo web` from a worktree serves the symlinked checkout's
portal code, not the branch's.

```sh
command -v roborepo   # which file the name resolves to
type -a roborepo      # every match, to spot shadowing
roborepo version      # appRoot confirms which copy actually ran
```

`roborepo version` is the reliable check — its `appRoot` line names the code that ran.

## Moving to a different workspace

`workspaceRoot` is relocatable — useful for keeping custom content in a synced or version-controlled
directory.

```sh
roborepo workspace use ~/Dropbox/roborepo-workspace   # create/select, records pointer
roborepo workspace status                             # confirm
roborepo workspace validate                           # check for conflicts
```

The pointer is stored in `<stateRoot>/workspace-root.json` and reused while `stateRoot` stays put.
`ROBOREPO_WORKSPACE_ROOT` overrides it per shell without changing the recorded choice.

```mermaid
flowchart LR
  DIR["another directory"] -->|"workspace use<br/>selects"| WS
  PTR["stateRoot/<br/>workspace-root.json"] -->|"records which"| WS
```

## Required rules

- Never write to `appRoot` at runtime; it is replaced on upgrade.
- A custom skill or command may not shadow a built-in one — `workspace validate` rejects it.
  Built-in *packages* are the exception: they can be replaced with a typed `replace` entry in
  `overrides/resources.json`.
- Moving `stateRoot` orphans the workspace pointer; re-run `workspace use`.

## Edge cases

**Upgrading the package.** The npm directory is version-specific, so harness symlinks pointing at
the old one go stale. `install-state.json` records the previous install root so `maintenance repair` and
`uninstall` can reclaim those links. Its value is expected to be out of date — that is what makes
reclaim possible.

```sh
roborepo maintenance repair
```

**Shared workspace, two machines.** `stateRoot` is machine-local. Point both machines at one synced
`workspaceRoot`, but let each build its own `stateRoot` rather than copying it, or you import stale
install records and absolute paths.

**A stale `roborepo` on `PATH`.** A leftover development symlink can shadow the installed command.

```sh
command -v roborepo
type -a roborepo
```

## Glossary

| Term | Meaning |
| --- | --- |
| Built-in | Content shipped in `appRoot`. Skills and commands cannot be shadowed; packages can be replaced via a typed override |
| Workspace pointer | `<stateRoot>/workspace-root.json`, recording the selected workspace |
| Override | An entry in `workspaceRoot/overrides/resources.json` that replaces a built-in resource |
