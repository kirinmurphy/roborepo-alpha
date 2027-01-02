# Using the `roborepo` CLI

`roborepo` is the single front door for setup, packages, skills, telemetry, and
maintenance. Run it with no arguments for an interactive menu, or call a command directly:

```sh
roborepo                # interactive menu
roborepo help           # primary commands and namespaces
roborepo help <name>    # help for one namespace, e.g. roborepo help package
```

> If `roborepo` is not found, run `roborepo doctor` (or `./bin/roborepo doctor` from a checkout
> before the first install) — it reports whether the command is installed and on `PATH`, with the
> exact fix.

## Install and PATH

An npm install puts `roborepo` on your `PATH` through npm. A checkout install
(`./scripts/install/main.sh`) wires it for you on macOS and Linux: it symlinks `bin/roborepo` into
`~/.local/bin/roborepo` and adds `~/.local/bin` to your shell profile if it is missing. Every
`roborepo update` re-checks both.

| Shell | Profile the installer edits |
| --- | --- |
| zsh | `~/.zshrc` |
| bash | `~/.bash_profile` on macOS, `~/.bashrc` on Linux; whichever already exists wins |
| other | `~/.profile` if it exists; otherwise the installer prints the line to add instead of guessing |

Set `ROBOREPO_SHELL_PROFILE=/path/to/profile` to choose the file yourself. Open a new shell after
the first install so the command resolves.

On Windows with PowerShell, add `~/.local/bin` to your `PATH` by hand (System Environment Variables
or `$PROFILE`), then restart the shell. Without Git Bash, call the Node entry directly:
`node <repo>/scripts/cli/main.mjs <args>`.

## First Run

| Command | What it does |
| --- | --- |
| `roborepo web` | On a fresh install, runs one-time setup, then opens the portal. See [First-Time Setup](../guides/first-time-setup.md). |
| `roborepo init [--dry-run] [--force]` | Runs the same setup, then asks whether to configure in the browser or the CLI. Safe to re-run: a completed install reports and exits. `--dry-run` previews; `--force` re-runs the full workflow. |
| `roborepo library` | Opens the Package Library to change which behaviors are enabled. Same as `roborepo package manage`. |

A bare, interactive `roborepo` on an uninitialized install goes into `init` automatically. Explicit
commands are never gated on initialization — `doctor`, `version`, and `--help` work before it, and
bare non-interactive invocations open the normal menu rather than a wizard, so scripts are safe.

Zero detected harnesses is a valid initialization: install or launch a supported harness later and
run `roborepo harness refresh`.

## Setup and Maintenance

| Command | What it does |
| --- | --- |
| `roborepo update [--dry-run] [--verbose] [--on-conflict keep\|overwrite\|abort] [--accept-repo]` | Re-applies harness config on this machine: copied files, rendered rules, root config, command install, and shell wiring. Use after pulling repo changes or upgrading the package; `--verbose` includes unchanged items in the report. With token tracking on, it records a [change marker](telemetry.md#markers) for each large rule or skill change it installs. `--on-conflict` sets the [collision policy](../guides/install-workflows.md#collision-policy). It records the GitHub repo the app folder's `origin` names, whose merged permission files then install without a prompt; when `origin` names another repo it refuses, and `--accept-repo` records the new one (the push guard asks you first). |
| `roborepo version` | Prints the package version and the directories RoboRepo runs from. |
| `roborepo config status` | Shows enabled behaviors and packages. |
| `roborepo config root inspect` | Read-only report of each harness root config (`~/.claude/settings.json`, `~/.codex/config.toml`): baseline vs. active file and its drift state — `in sync`, `has local changes` (changed since RoboRepo's last write; the next update keeps them and adds RoboRepo's entries), or untracked — plus the last logged RoboRepo write to each file and what triggered it (`~/.roborepo/logs/config-writes.jsonl`). |
| `roborepo doctor [--verbose]` | Runs harness health checks for config files, links, helper commands, dependencies, and generated outputs. Also warns, without failing, when the running Node.js line has reached end of life or is behind that line's latest security release (needs nodejs.org; skipped under Codex, whose sandbox ends a command that contacts it; set `ROBOREPO_SKIP_NODE_RELEASE_CHECK=1` to skip). Run inside a repo whose `origin` is on GitHub, it adds one line on that repo's [branch protection](#branch-protection), also without failing (needs `gh`; set `ROBOREPO_SKIP_PROTECTION_CHECK=1` to skip). |
| `roborepo doctor --installed [--verbose]` | Verifies that installed harness paths resolve correctly; also fails when a local store is over its size cap. |
| `roborepo maintenance repair [--dry-run] [--on-conflict ...]` | Repairs a moved or renamed checkout by relinking stale symlinks against the current path; it leaves copied config content alone. |
| `roborepo maintenance repair local-config [--dry-run or --apply]` | Recovers safe local Claude/Codex settings from recent backups when `update` or `doctor --installed` reports local config repair candidates. |
| `roborepo maintenance stores [list]` | Lists the local stores RoboRepo keeps on disk — telemetry spools, runtime history, capture logs, browser evidence, agent scratch folders — with each one's size against its bound. |
| `roborepo maintenance stores reset <id> [--all] [--dry-run]` | Reclaims space in one store. Applies that store's own retention policy, or with `--all` clears it outright. `--dry-run` lists what the reset would remove, with sizes and ages, and removes nothing. A store whose folder is a link is left alone, except that `--all` removes the link and keeps the folder it points to. Store ids come from `stores list`. |
| `roborepo maintenance portal-pids [--reap]` | Lists `~/.roborepo/portal/server-<port>.pid` files and whether each one's process is still alive. `--reap` deletes only entries whose process is gone, never a running portal or one owned by another user. |

From a development checkout, two more commands render generated files after you edit their sources:

| Command | What it does |
| --- | --- |
| `roborepo config rules --check` | Verifies generated Claude/Codex global instruction files. |
| `roborepo config permissions [--render\|--check]` | Applies permissions to live harness config; `--render` / `--check` render or verify the generated outputs from `manifests/inventory/agent-permissions.json` (development checkout). |

## Workspace

The workspace is RoboRepo's folder for what you make: your own skills, overrides, and MCP list.

| Command | What it does |
| --- | --- |
| `roborepo workspace status` | Prints where the workspace is, and on its `location:` line whether you chose that (`chosen`), never chose (`default`), or `ROBOREPO_WORKSPACE_ROOT` sets it (`env`). |
| `roborepo workspace move <folder>` | Copies the workspace into `<folder>` (into `<folder>/roborepo-workspace` when the folder holds other things), points RoboRepo at it, and re-applies it to every harness. A folder that already is a workspace is used as it is, and a folder of skills (package folders at its top or in its `packages` folder) becomes the workspace with its skills left where they are; either needs the current workspace to hold none of your files, as does a folder inside the current workspace or one that holds it. An old folder holding your files is left as it was; one holding none is cleared of what RoboRepo made there. |
| `roborepo workspace use <path>` | Points RoboRepo at `<path>`, creating a workspace there if needed, without copying anything. |
| `roborepo workspace apply` | Re-applies the workspace's packages that are on, and its skills and commands, to every harness. |
| `roborepo workspace validate` | Checks the workspace's files. |

## Uninstall

| Command | What it does |
| --- | --- |
| `roborepo uninstall [--dry-run] [--yes] [--delete-workspace]` | Removes RoboRepo-managed harness configuration and machine-local state, then (in package mode) the npm package. `~/.roborepo/workspace` is preserved by default. `--dry-run` previews without changing anything; `--yes` is required to run destructively without a TTY; `--delete-workspace` also removes `~/.roborepo/workspace`. |

Run `roborepo uninstall` rather than `npm uninstall`: removing the npm package alone leaves your
RoboRepo configuration in place. See [Uninstall](../guides/install-workflows.md#uninstall).

## Add a Skill You Already Have

| Command | What it does |
| --- | --- |
| `roborepo add skill <folder> [--id <id>] [--off] [--json]` | Copies a folder that holds a `SKILL.md` into your workspace as a new Local package, turns it on, and prints a receipt. The package and its skill take the folder's name as a slug unless `--id` names them; the description comes from `SKILL.md`. Your folder is left as it is, and its `.git` folder is not copied. `--off` adds the package without turning it on. Refuses a name already used by any package or workspace folder, and a folder without `SKILL.md`; a package that does not validate is deleted again, so a refused add writes nothing. |
| `roborepo add skill <github-url> [--package <id>] [--off] [--yes] [--json]` | Adds the repo as a package source (or reuses it when it already is one), then installs and turns on the skill it offers, through the same preview and confirmation as `roborepo package install`. A repo that offers several skills asks which one, or takes `--package <id>`. |
| `roborepo add` | Asks for the skill folder or GitHub URL. |

The receipt names the package, the files written or the repo and commit installed, each harness the
skill now shows in, and the commands to inspect, turn off, and remove it:

```txt
Added skill: my-reviewer

Package:     my-reviewer (Local, on)
Wrote:       ~/skills/my-reviewer/package.config.json
             ~/skills/my-reviewer/skills/my-reviewer/
Copied from: ~/Downloads/my-reviewer (your copy is unchanged)
Applied:     Claude Code skills, Codex skills

Inspect:     roborepo package inspect my-reviewer
Turn off:    roborepo package disable my-reviewer
Remove:      roborepo package remove my-reviewer   (leaves the folder in your workspace)
```

A folder whose name a harness already uses for its own skill (`~/.claude/skills/<name>`, say) is
refused before anything is written, since RoboRepo leaves that skill in place and the new one would
never load there; choose another name with `--id`. `package dev create` and `package dev add-skill`
refuse the name the same way. A GitHub skill keeps its repo's name, so it is still added.

When the skill does not reach every harness, a `Not applied:` line gives the reason, such as that
harness's own skill of the same name. Like
`package enable`, a partly applied add still exits 0, and one whose apply stopped on an error
prints the receipt with the error and exits 1. `--json` returns the same facts as an object.

## Packages

| Command | What it does |
| --- | --- |
| `roborepo package list [--available] [--json]` | Lists packages grouped by category with live enabled/disabled status. A package that is not from the built-in library shows its source, and `update available` when its source has a newer revision. `--available` adds packages a Git source offers that are not installed; `--json` prints every package's source, tab, trust, and available, installed, active, and update state. |
| `roborepo package inspect <id>` | Prints the full manifest for one package. |
| `roborepo package enable <id>` | Enables a package and applies it immediately — permissions, hooks, rules, MCP, and commands install without a separate `roborepo update`. Packages it includes turn on with it. Prints one checked result per package: `enabled`, `partial` (some pieces did not land; named), or `blocked` (applying stopped on an error; exits 1). |
| `roborepo package disable <id> [--cascade]` | Disables a package and removes its owned contributions immediately, along with any package that was on only because it included it. See [Dependencies](#package-dependencies). |
| `roborepo package reconcile` | Re-applies every enabled package, removes packages RoboRepo installed that are no longer enabled (for example a dependency no package includes any more), and drops stale entries for packages no longer in the catalog. Cleanup removes only packages RoboRepo recorded as installing, never one it did not install; like `package disable`, removing one takes out every entry its manifest lists. |
| `roborepo package adopt-live [--dry-run]` | Detects externally installed package behavior and marks it enabled without reinstalling it. |
| `roborepo package validate [id]` | Validates one package or the whole catalog against the manifest schema. |
| `roborepo package dev create <id> [--kind=empty\|auto-skill\|skill-command\|standalone-command] [--description=...] [--default-enabled=true] [--workspace]` | Scaffolds a new package under `globals/packages/<id>/` (dev checkout) or `~/.roborepo/workspace/packages/<id>/` (package mode). `--workspace` writes to the workspace in a dev checkout too, so the package is a Local one. `--default-enabled=true` turns the package on without an enable step; it works for built-in and Local packages, the only ones whose `defaultEnabled` RoboRepo honors. Refuses to overwrite an existing package. |
| `roborepo package dev add-skill <package-id> <skill-id> [--command] [--description=...]` | Adds a skill to an existing package: its `SKILL.md`, its resource entry (with a slash command under `--command`, which installs only for built-in packages), and an empty trigger fixture to fill. Refuses a skill ID or command another package already claims, and leaves the package unchanged if the result does not validate. |

Most users only need `list`, `inspect`, `enable`, and `disable`.

### Package sources and installing

Packages come from **sources**. Two always exist: `builtin`, the library that ships with RoboRepo,
and `local`, your workspace's packages folder. You can add a public GitHub repository; a folder of
your own skills becomes the workspace instead (`roborepo workspace move`). A package is **available** when a source offers it, **installed** when RoboRepo
has it, and **active** when it is enabled. Installing never enables, and refreshing a source never
installs. A package from a source you added cannot switch itself on: RoboRepo ignores its manifest's
`defaultEnabled`, and the install preview shows that the manifest asked. Only built-in packages and
your own Local packages can be on by default.

| Command | What it does |
| --- | --- |
| `roborepo package source list [--json]` | Lists sources with their tab, trust, and how many packages each offers and has installed. |
| `roborepo package source add <github-url> [--id <id>]` | Adds a GitHub repo (`https://github.com/<owner>/<repo>`, or a `file://` URL for a local clone or mirror). A folder is refused: to use a folder of skills, make it the workspace with `roborepo workspace move <folder>`; a folder source added earlier stays listed until removed. A repo is fetched at one commit and listed; nothing is installed. A repo in RoboRepo's trusted catalog is added as **trusted** and pinned to its reviewed commit; any other repo is **unverified**. |
| `roborepo package source refresh [source]` | Fetches the newest listing of one or every Git source. Installed packages keep their commit until you update them. Offline, it fails and keeps the last listing. |
| `roborepo package source info <source>` | Shows one source and the packages it offers. |
| `roborepo package source enable\|disable <source>` | Turns a source on or off. Packages installed from a Git source stay usable, because RoboRepo keeps a copy. Packages from a disabled folder source become **unresolved**: they stay selected but are not applied, and `doctor` reports them until the source is enabled again. `builtin` cannot be disabled. |
| `roborepo package source remove <source> [--keep-installed]` | Removes a source. Refused while packages are installed from it. For a Git source, `--keep-installed` keeps its installed copies usable without the source; a folder source's packages are used in place, so remove them first. Never deletes your files. `builtin` and `local` cannot be removed. A source id that installed packages still name cannot be reused for another repo. |
| `roborepo package source trusted` | Lists the trusted catalog of vetted repos. |
| `roborepo package source suggested [--json]` | Lists the GitHub repos RoboRepo suggests, each with what it offers and either the source id it was added as or the `roborepo package source add` command that adds it. Reads a list shipped with RoboRepo; nothing is downloaded. |
| `roborepo package install <package\|source/package> [--yes]` | Installs a package without enabling it. For a Git package it first prints what the package contains (skills, rules, hooks, scripts, permissions); a package from an **unverified** source asks for confirmation, or needs `--yes` in a script. Packages it requires are shown and confirmed the same way. Installing an already-installed package keeps its commit; use `update` to move it. A local package is used in place, never copied. |
| `roborepo package install <source> --all [--yes]` | Installs every package a GitHub source offers that is not installed yet, after one preview of all of them and one confirmation. It takes what the source lists now; a package the source adds later is installed only when you ask. Packages already installed are left as they are. |
| `roborepo package update <package> [--yes]` | Moves a Git package to its source's newest revision (for a trusted source, the newest reviewed commit), after showing which files change and asking to confirm; `--yes` skips the question and prints the change it made. An enabled package is re-applied, and anything the new revision dropped is removed. |
| `roborepo package remove <package>` | Removes an installed package, disabling it first if it is on. A built-in (System) package cannot be removed; disable it instead. Removing a local package forgets RoboRepo's record and leaves your folder. A package another installed package requires is refused until that one is removed. A package that is still on but unresolved (for example, a package it requires went missing) is turned off from its own files first (its recorded folder for a local package, even when that source is disabled), or from its pinned revision when its copy was deleted; if neither is available, it is removed with a warning that hooks and hook scripts, MCP servers, config changes, or services it added could not be taken out. |

When two sources offer the same package name, RoboRepo never picks one for you:

```text
Multiple sources provide "code-style":

  builtin/code-style
  local/code-style

Choose a qualified package name.
```

Install the one you want by its qualified name (`roborepo package install local/code-style`);
later commands keep using that choice. If that source stops offering the package, a bare name
is refused rather than switched to another source; install a qualified name to switch. A workspace `replace` override in
`overrides/resources.json` also counts as choosing `local`.

Exit codes for scripts: `2` usage, `3` ambiguous name, `4` needs confirmation (`--yes`), `5`
source unreachable, `6` refused, `7` invalid package. Schemas and internals are in
[Package Sources, Provenance, and the Install Store](../../internal/package-sources.md).

### Package dependencies

A package can **include** other packages (they turn on with it; the manifest field is `requires`)
or **recommend** them (they are offered, never turned on for you). RoboRepo records only the
packages you turned on; an included package stays on while any package you turned on still
includes it, and turns off with the last one.

| You run | What happens |
| --- | --- |
| `package enable <id>` | `<id>` and everything it includes turn on. In a terminal you are asked about each recommendation that is off; in a script they are only listed. |
| `package disable <id>` for a package you turned on | It is turned off, unless another package you turned on includes it. Then it stays on and the result names that package. |
| `package disable <id>` for a package that is on only because another includes it | Refused, naming the packages that keep it on. `--cascade` turns those off too, and it goes with them. |
| `package enable` or `disable` on a dependency-only package | Refused: it has no switch of its own and follows the packages that include it. One exception: `disable` removes it when the registry records it as a selected package (an older registry, or a package that later became dependency-only). |

## Local Portal

| Command | What it does |
| --- | --- |
| `roborepo web [--no-open] [--port <n>]` | Starts the local portal on `127.0.0.1` (default port `4317`) and opens it. `/agents` manages packages and permissions, `/plans` browses plan docs, `/runtime` lists local web apps, and `/settings` holds repos, harnesses, and token tracking. |
| `roborepo web --detach [--no-open] [--port <n>]` | Starts the same portal in the background. A cold start can take ~30s. |
| `roborepo web stop [--port <n>]` | Stops the detached portal. PID files are tracked per port, so pass the same `--port` used to start it. |
| `roborepo runtime [--json] [--open]` | Lists active localhost HTTP apps, prints the portal snapshot as JSON, or opens `/runtime`. |

If a portal is already running on the port, `roborepo web` reuses it when it runs current code and
restarts it when the code has changed since it started.

See [Plan Suite Walkthrough](../guides/plan/lifecycle/plan-suite.md) and
[Runtime](runtime.md) for the pages.

The `roborepo plans` commands the plan suite runs are listed in the
[Plans page reference](plans-portal.md#cli). Two of them are hooks rather than commands you type.
With plan-suite on, Claude and OpenCode run `roborepo plans session-title --harness <id>` on each prompt to
title the session after its plan stage, and Claude and Codex run `roborepo plans skill-gate
--harness <id>` before a shell command that names `roborepo plans`, to hold a plan-store write
until the running plan command's always-required skills are loaded.

## Telemetry

Telemetry is local and opt-in. See [Telemetry](telemetry.md) for what is captured, and the
[Telemetry Audit Guide](../guides/telemetry.md) for `/telemetry-audit`, which reads the report for you.

| Command | What it does |
| --- | --- |
| `roborepo telemetry enable` / `disable` | Turns capture on or off. |
| `roborepo telemetry status` | Shows capture state. |
| `roborepo telemetry report [--format text\|json] [--deep] [--conditions]` | Prints ranked actions, spikes, sessions, and cost breakdowns. `--format json` prints one JSON document. `--deep` adds an LLM summary of the computed findings. |
| `roborepo telemetry oracle [--json]` | Checks the report's calculations against an independent implementation over local telemetry. Exits 0 when they agree, 1 on a disagreement, and 2 when the check is inconclusive. |
| `roborepo telemetry mark --type <type> --title <title> [...]` | Records a marker, such as a change you want to measure. `--action-kind` ties it to an action from the report; `--scope all` says it reached every repo; `--sessions-using <skill>` compares only the sessions that loaded one skill. `/telemetry-marker` composes it for you in an agent session. |
| `roborepo telemetry experiment start\|end\|status [<id>]` | Starts, ends, or inspects an experiment. |
| `roborepo telemetry export` | Prints the raw capture data as JSON. |
| `roborepo telemetry backup` | Snapshots telemetry data to `~/.roborepo/telemetry-backups/`. |
| `roborepo telemetry purge --all [--backup]` | Deletes all telemetry data; `--backup` snapshots it first. |
| `roborepo telemetry install` | Wires only the capture hooks, for measuring usage before adopting the rest of RoboRepo. |

## Browser Evidence

Agents use these commands to check a local web app in a real browser and show you what they saw.
They need the `feature-verification` package; without it, both exit non-zero and print
`roborepo package enable feature-verification`.

| Command | What it does |
| --- | --- |
| `roborepo browser probe [--dir <path>] [--provider <id>] [--json]` | Reports whether Playwright and Chromium are reachable from `<path>` (default: the current directory) and which captures work: screenshot, video, trace. Never installs or launches anything. |
| `roborepo browser run --scenario <path> [--capture screenshot,video,trace] [--url <url>] [--serve <command>] [--timeout <seconds>] [--provider <id>] [--json]` | Runs a scenario and reports its result. Exits 0 only when the run passed. |

A scenario is either a Playwright test file from the project (`*.spec.*`, `*.test.*`), run by the
project's own test runner and config, or a JavaScript module whose default export receives
`{ page, context, url, check, screenshot }`. In a script, only `check(name, fn)` produces an
assertion; a script that only navigates and captures reports `unverified`.

`--url` is the app to check, as an `http://` or `https://` URL. If something already answers
there, the run uses it and never stops it. Otherwise `--serve` names the dev command to start it;
the run waits for the URL, then stops that command's whole process group when it finishes, when it
is interrupted (Ctrl-C, or a harness ending a long command), and including a server the command
put in the background. Test files read the URL from `ROBOREPO_BROWSER_URL`. `--timeout` (default
120 seconds) bounds both the wait for the app and the scenario itself; a scenario that runs past it
is `failed`, and a test file's runner is shut down gracefully so its config's `webServer` stops too.
`--provider` picks what drives the browser; `playwright` is the only one and the default.

Every run result has these four fields. With `--json`, the output also names the `provider`, the
`runId` that prefixes its evidence file names, and the `scenario` as an absolute path.

| Field | Meaning |
| --- | --- |
| `status` | `passed` (executed checks passed), `failed` (a check or the run failed), `unverified` (ran, but nothing was asserted), or `blocked` (could not run: no Playwright, no browser, no app, or a scenario that does not load). |
| `checks` | One entry per test or `check()`, each `passed` or `failed`, with the failure message. |
| `artifacts` | Files that exist on disk, each with its type. |
| `limitations` | What was not captured or checked, and why, including the exact install command when something is missing. |

`browser probe --json` prints `provider`, `available` (Playwright and a headless Chromium were
found), `capabilities` (`screenshot`, `video`, `trace`, each `true` or `false`), `limitations`, and
`playwright`: its `source` (`project` or `roborepo`), `package`, and `version`, or `null` when no
Playwright was found.

A screenshot or recording shows what the browser displayed. It does not prove the behavior is
correct; only checks do. For test files, screenshots and video come from the project's Playwright
config (`use.screenshot`, `use.video`), and `trace` is passed to the runner. A test file never
changes the project: missing screenshot baselines are not written (`--update-snapshots=none`), and
a committed baseline Playwright attaches to a failure is copied into the evidence, not moved.

**Playwright is installed only when needed.** RoboRepo does not ship it, and enabling the package
downloads nothing. A run uses the project's own `playwright` or `@playwright/test` when it has one.
In a linked Git worktree with no `node_modules` of its own, the project's install is the one in the
primary checkout.
Otherwise the result is `blocked`, and its limitation holds an `npm install --prefix
~/.roborepo/browser/tools …` command. It installs the Playwright package into RoboRepo's tool
directory, never into the project, and Chromium and ffmpeg into Playwright's shared per-user browser
cache (for example `~/Library/Caches/ms-playwright` on macOS or `~/.cache/ms-playwright` on Linux),
so browsers the machine already downloaded are reused. An agent runs that command only through
your normal permission prompt. `browser run` is never added to agent allowlists, because it
executes scenario code.

Evidence is written to `~/.roborepo/browser/evidence/` as `<run-id>-<n>-<type>.<ext>` and kept for
14 days or 250 MB, whichever comes first. Old files are removed when a later run starts; the store
appears in `roborepo maintenance stores` as `browser-evidence`.

## Skills

| Command | What it does |
| --- | --- |
| `roborepo skill adopt <name>` | Moves an unmanaged native skill into shared RoboRepo source and refreshes the managed harness views. |
| `roborepo skill export-to-project` | Copies shared skills into the current project and leaves a shareable zip bundle. |
| `roborepo skill link-project` | Links a project's `.codex/skills` into existing `.claude/skills` folders. |
| `roborepo skill sync-global` | Refreshes the shared skill cache and global harness links after adding or removing shared skills. |
| `roborepo skill inspect <name>` | Reports skill source, managed/unmanaged ownership, native collision state, and per-harness install state. |
| `roborepo skill native [--full]` | Shows native Claude/Codex plugin entrypoints; `--full` prints native help output inline. |
| `roborepo skill audit [--check]` | Renders or checks the shared skill invocation audit. |
| `roborepo skill triggers [--check]` | Checks trigger and near-miss fixtures from each package's optional `globals/packages/<package-id>/skill-triggers.json`. |
| `roborepo skill render-commands [--check]` | Renders generated slash commands from package `slash-command` resources, or verifies them. |

See [RoboRepo Skills Interface](roborepo-skills.md) for the managed/native boundary and examples.

## MCP Setup

| Command | What it does |
| --- | --- |
| `roborepo mcp add <name-or-url> [--harness <id>] [--dry-run] [--skip-claude-permission]` | Registers an MCP server with every managed harness that supports MCP (Claude, Codex, OpenCode). Repeat `--harness <id>` to target a subset. |
| `roborepo mcp apply [--dry-run]` | Applies registered MCP servers. |

| You pass | Registered as |
| --- | --- |
| A preset name from `manifests/inventory/mcp-presets.json` | That preset |
| Any other name | A `uvx` package |
| An HTTP URL | An HTTP server |

- `mcp add` writes each harness's active config, not the repo baseline, so the server works
  immediately.
- For Claude it also allows the server's tools in `~/.claude/settings.json`, so you are not prompted
  on every call; `--skip-claude-permission` skips that.
- `--dry-run` prints the planned writes without changing anything.

## Command Output

| Command | What it does |
| --- | --- |
| `roborepo run <cmd> [args...]` | Runs a command and prints a trimmed output tail so noisy checks stay readable. |

> `roborepo dev …` exists only in a Git checkout of RoboRepo itself; the scripts it drives are not
> published to npm, so an installed copy reports that it requires a development checkout.

## Scratch Folders

| Command | What it does |
| --- | --- |
| `roborepo scratch <name>` | Prints `~/.roborepo/scratch/<name>/`, creating it if needed. `<name>` is a plan id or a short topic: one path segment of letters, digits, `.`, `_`, and `-`. |
| `roborepo scratch <name> --fresh` | Prints a new, empty folder inside `~/.roborepo/scratch/<name>/`, under a name no other call used. Use it instead of `mktemp -d` or emptying a folder: it deletes nothing, and the store's cleanup removes it with `<name>`. |

Agents write temporary files that are not throwaway files in Claude here: throwaway files in Codex,
notes handed between sessions, a long investigation's intermediate results. Both harness sandboxes
let shell commands write this folder. Each call removes scratch folders unchanged for 14 days, or
the oldest ones once the store passes 500 MB, but never the folder it prints and never a folder
changed in the last hour, which another session may still be writing; the newest folder is always
kept. A folder's age is the newest change anywhere inside it. The store appears in
`roborepo maintenance stores` as `scratch`.

When the printed folder is outside what `roborepo delivery pr-body` reads (an overridden `HOME` or
`ROBOREPO_STATE_ROOT` moved it), the command also prints a note on stderr: write a pull request body
in the system temp folder instead.

## Development checkout helpers

These run only from a development checkout. The first two run inside the harness's shell sandbox, write
only under the scratch store, and refuse a scratch store that sits inside a Git checkout.

| Command | What it does |
| --- | --- |
| `roborepo dev git-fixture <name> [--bare-remote] [--default-branch <branch>] [--branch <branch>] [--commits <n>]` | Creates a throwaway Git repo in a new folder under `~/.roborepo/scratch/<name>/` and prints its path: `--commits` commits (1 by default) on the default branch (`main`), then with `--bare-remote` a bare clone wired up as `origin`, then `--branch` checked out. User and system Git config, hooks included, do not apply |
| `roborepo dev sandbox-home run <name> -- <init\|setup> [<args>…]` | Runs `init` or `setup` with `HOME`, the state root, and the working folder under `~/.roborepo/scratch/<name>/`, with no terminal attached, so `init` does not open the portal. Variables that name a harness home (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, the XDG folders) are cleared. Any other subcommand is refused: a moved `HOME` does not isolate the current repo. A reused folder whose workspace, or a folder `setup` writes into, leads outside it through a link is refused |
| `roborepo dev delivery-check-preview [--harness <id>]` | Says which harnesses `delivery-check` would start and what it would do. Starts nothing, so agents run it without a prompt |
| `roborepo dev delivery-check --deliver [--harness <id>]` | Compares how each enabled harness delivers finished work. Without `--deliver` it refuses and names the preview. One agent session per harness, one after another, adds a line to a doc, opens a real draft pull request on `origin`, and waits for CI. For each harness it prints every shell command, approval request (and who answered), refusal, and blocked host, where the session moved and its last message, then the steps a clean delivery does not take |

`dev delivery-check --deliver` asks for approval every time, uses model tokens and CI time, and takes
about an hour per harness. Run it from a terminal, or approve it outside the shell sandbox: it stops
before starting anything when it cannot write a harness home or the worktree folder, or when the
primary checkout has uncommitted changes. Ctrl-C, or closing the terminal, also under `nohup`, stops the
session that is running and still cleans up. Afterwards, also when a session failed or ran out of time, it
closes the pull requests and removes the branches and worktrees RoboRepo made for the sessions; anything
it could not remove, or that holds someone else's push, is marked `✗`. Any other branch or worktree that appeared meanwhile, also one a
session made with Git itself, is marked `◎` and left, with any pull request, because it may be another
session's. An edit or commit a session leaves in the primary checkout, pushed or not, or another branch
it leaves it on, is named and kept, and no later harness starts. It exits 0 only when every enabled harness was
started and delivered with no deviation.

## Case Studies

With the case-study skill turned on, `/plan-close` writes an article about the main design decision
of each closed plan marked `case_study: write`, and saves it in a folder you choose once. These
commands set that folder and save into it. They work inside a repo that has a plan store.

| Command | What it does |
| --- | --- |
| `roborepo case-study config --destination <path>` | Sets the default folder. `{repo}` in the path becomes the repo's name, the one `roborepo plans validate --json` reports |
| `roborepo case-study config --repo <repo-id> [--destination <path>] [--anonymize <true\|false>]` | Sets one repo's own folder, or whether its articles hide the project's name (they do by default) |
| `roborepo case-study where [<plan-id>] [--json]` | Prints the current repo's id, folder, and `anonymize` value, and, for a plan, its draft's scratch folder name and where its case study was saved, if it was. Exits 1 when no folder is set, its parent does not exist, or its path goes through a link |
| `roborepo case-study save <plan-id> <draft.md> [--json]` | Copies a finished draft from `~/.roborepo/scratch/` into the folder as one new file, named from the article's title |

```sh
roborepo case-study config --destination "~/notes/content/posts/{repo}"
```

Turning the package on asks for the folder while none is set. `roborepo package enable
case-study-pack`, or accepting it as `plan-suite`'s recommendation, asks `Case study folder (blank to
skip):` in a terminal, asks again after a refused folder, and saves it. The folder above `{repo}`
(for `~/notes/posts/{repo}`, `~/notes/posts`) must exist; without `{repo}`, the folder's parent must.
Blank skips: the package stays on with no folder, and the next enable asks again. A pipe, a script,
or an agent is asked nothing and sees `Case study folder not set. Set it with:` and the command
above; so does the setup wizard when it turned the package on. A `--dry-run` enables nothing and
says nothing about it. The portal asks in a dialog instead; see the
[Agents page reference](config-control-panel.md#case-study-folder).

The settings live in `~/.roborepo/case-study/settings.json`, on this machine only:

```json
{
  "schemaVersion": 1,
  "destination": "~/notes/content/posts/{repo}",
  "repos": {
    "git:github.com/<owner>/<repo>": { "destination": "~/notes/content/posts/<folder>", "anonymize": false }
  }
}
```

A destination is an absolute path or starts with `~/`. `save` creates its last folder when that is
missing, and records each saved plan in `~/.roborepo/case-study/written.json`. It never commits the
file it writes. Agents run it without a prompt, so it refuses:

- a plan that already has a saved case study, or a malformed plan id;
- a draft outside the scratch folder, one that links out of it, or a file that is not `.md`;
- a filename already taken, by a file or a link: it never overwrites;
- a destination whose parent folder does not exist, or that is a file;
- a repo whose folder name starts with `.`, when the destination uses `{repo}`;
- a destination that is a link or sits under one, unless the link is your home folder itself or above
  it: set the folder by its real path instead;
- a missing or one-word English title, because agents read some one-word files, such as `claude.md`, as
  instructions;
- a `ROBOREPO_STATE_ROOT` or `HOME` that points anywhere but your account's own `~/.roborepo`.

When the session may not write the folder, as in Codex, `save` writes nothing, exits 1, and prints the
same command to run in your own terminal.

## Worktree preservation and recovery

Use `git worktrees cleanup` to inspect committed landing and local preservation separately.
JSON rows include remaining paths, assessed tips, evidence, individual removal outcomes, and
`legacyRecoveryPending`. New removals are permanent and create no recovery refs.
See [worktree states and cleanup](repositories.md#worktree-states-and-cleanup) for the safety rules.

| Command | Behavior |
| --- | --- |
| `roborepo git worktrees cleanup [--apply] [--json]` | Check every linked worktree and say what would free each one it keeps; with `--apply`, remove those whose work landed more than a day ago with their local branches, delete landed branches that have no worktree (never the base branch), clear registrations whose folder is gone, and delete empty leftover folders |
| `roborepo git worktrees cleanup --remove <branch-or-name> --confirm --apply [--json]` | Remove only proven-preserved work, or retry recorded branch retirement |
| `roborepo git worktrees discard-preview <branch-or-name> --scope leftovers\|all [--base <branch>] [--keep-branch] [--json]` | Preview complete loss, issue a one-use receipt, and print the exact `discard` command that applies it. Deletes nothing and runs without a prompt. With `--keep-branch`, the receipt removes only the checkout: the branch and its commits stay |
| `roborepo git worktrees discard-preview --plan <id> [--base <branch>] [--keep-branch] [--json]` | Preview leftovers for a completed plan whose committed work is landed |
| `roborepo git worktrees discard <branch-or-name> --receipt <receipt> --apply [--json]` | Apply the reviewed receipt; also accepts `--plan <id>` instead of the selector. Refuses without a receipt, naming `discard-preview`, and keeps its prompt. The receipt decides the scope, base, and whether the branch is kept |
| `roborepo git worktrees legacy-recovery [--discard <ref>]... [--json]` | Inventory legacy refs and propose resolutions |
| `roborepo git worktrees legacy-recovery [--discard <ref>]... --approve <digest> --apply [--json]` | Apply the exact reviewed migration inventory |
| `roborepo git worktrees archives [--json]` | List existing snapshots and committed-tip backups |
| `roborepo git worktrees restore <archive-id-or-abandoned-ref> --destination <new-path> [--apply] [--json]` | Preview or restore into a fresh detached worktree |
| `roborepo plans merge-readiness <plan> [--base <branch>] [--json]` | Require committed fresh review/approval, a clean worktree, current reviewed base, and a branch tip equal to its remote-tracking upstream (offline; fetch first; passes with no remote) |

Stop writers before removal. Discard previews exit 0 only with a receipt; apply exits 0 only for
`action: "removed"`. Stale receipts require another preview and confirmation. Partial removal
reports a guarded retry command. The removed `archive-remove` command has no alias.
Merge readiness is read-only: exit 0 means ready, 1 means refused, and 2 means usage error.
It identifies assessed branch/base tips without authorizing a merge or checking remote protection.

## Branch protection

A RoboRepo repo depends on two branches that GitHub should guard. `repo-plans` holds the only copy
of the repo's plans, and the default branch should change only through a reviewed pull request that
passed CI. `roborepo protect` checks both against one policy and, when you ask, applies it.

```text
roborepo protect [--check] [--json] [--skip main-merge | --unskip main-merge]
```

Run it inside the repo. It reads the repo's `origin` remote and calls GitHub through the GitHub CLI
(`gh`), using the account `gh` is signed in to.

| Form | What it does |
| --- | --- |
| `roborepo protect --check` | Reports the state and changes nothing. |
| `roborepo protect` | Prints the changes it will make, creates each missing RoboRepo ruleset and updates each one that differs from the policy, then reads the state again and reports it. Needs repo admin rights; without them it names the signed-in account and changes nothing. |
| `roborepo protect --skip main-merge` | Turns the merge rules off for this repo. Every clone and the portal read that choice from GitHub. |
| `roborepo protect --unskip main-merge` | Turns the merge rules back on. |

Add `--json` to any form for the full report as JSON.

### The policy

The policy is three GitHub rulesets. They are separate because a ruleset's bypass list applies to
every rule in it:

| Ruleset | Branch | Rules | Who can bypass | What it stops |
| --- | --- | --- | --- | --- |
| `roborepo-plans` | `repo-plans` | Block deletion, block force pushes, require linear history | No one | Deleting or rewriting plan history |
| `roborepo-main-integrity` | Default branch | Block deletion, block force pushes | No one | Deleting or rewriting the default branch, even by an admin |
| `roborepo-main-merge` | Default branch | Require a pull request with 1 approval, including approval of the last push; require the CI checks to pass | Repo admins | Direct pushes, unapproved merges, and merges while a check is failing or pending |

The required CI checks are the checks that report on pull requests: for each active workflow whose
file on the default branch names the `pull_request` event, the jobs that passed in its newest
successful pull-request run, combined. GitHub runs only the `.yml` and `.yaml` files directly in
`.github/workflows/`, so a workflow file deleted or moved elsewhere (into a subfolder, say) no longer
counts. A mention of `pull_request` on a comment line does not count; one anywhere else in the file
does, a job condition included. Code
scanning's default setup (CodeQL) runs from a repo setting rather than a file, and counts whenever
it is on. GitHub's other built-in workflows, such as Pages and Dependabot updates, never run on pull
requests and do not count. The checks are read each time the command runs. A workflow that
never runs on pull requests, such as a release or docs workflow, adds no check and keeps none.

CI that runs only on `push` or `pull_request_target` does not count either, even though its checks can
show on a pull request, so `roborepo protect` drops them from `roborepo-main-merge`. To require one,
add it to a ruleset you make by hand, which the command never edits.

The report says where the list came from:

| Situation | Required checks |
| --- | --- |
| A workflow that counts has a successful pull-request run with a passing job | Those job names |
| Workflows count, but none has such a run (old runs expired, every job was skipped, or Actions is turned off) | An existing `roborepo-main-merge` keeps the checks it already requires, and the report says they were kept and why. Without one, none |
| No workflow file on the default branch names `pull_request`, and code scanning's default setup is off | None. An existing `roborepo-main-merge` that requires checks reads `drifted`, and `roborepo protect` removes its status-check rule |

After a CI job is renamed, the state reads `drifted` as soon as a pull request with the new name has
a successful run, even before it merges. Running `roborepo protect` then requires the new name on
every pull request, so wait until the rename has merged.

A pull request that removes or renames a required job is held by the old check name, which nothing
will report: GitHub waits for a required check forever. Either merge it as a repo admin with the
bypass, then run `roborepo protect`; or run `roborepo protect --skip main-merge` first, merge it, then
run `roborepo protect --unskip main-merge`. A plain `roborepo protect` leaves a skipped merge
ruleset turned off.

The command writes only rulesets named `roborepo-*`. It never edits or deletes a ruleset you made by
hand. Managed and hand-made rulesets stack, so adding the managed ones never loosens protection.
The report lists each hand-made ruleset and marks it **covered** when the managed rulesets apply
every one of its rules at least as strictly, on the same branches, with no wider bypass, and still
will after the next `roborepo protect`. A covered ruleset is safe to delete in GitHub; the command
leaves that to you. GitHub shows bypass lists only to accounts that can manage rulesets, so for
anyone else no ruleset is marked covered, and a hand-made rule counts toward the policy without its
bypass list being compared.

Only the merge rules can be skipped. The plans and integrity rulesets have no opt-out.

### States and exit codes

| State | Meaning | Exit code |
| --- | --- | --- |
| `protected` | Every RoboRepo ruleset exists and matches the policy, or is skipped | 0 |
| `unmanaged` | Every policy rule applies, but through hand-made rulesets that let no more people bypass it than the policy does; `roborepo protect` adds the managed ones beside them | 0 |
| `missing` | A policy rule is absent from its branch: no ruleset applies it, only a hand-made ruleset with a wider bypass list does (such as an integrity rule admins can bypass), or the RoboRepo ruleset that should was disabled or lost it | 1 |
| `drifted` | A RoboRepo ruleset exists but differs from the policy | 1 |
| `conflicting` | Something on `repo-plans` will refuse plan saves: a ruleset rule other than the three on `roborepo-plans` (the report names the rule and its ruleset; exclude `repo-plans` from that ruleset), or a classic branch protection setting that requires a pull request, status checks, or signed commits, restricts who can push, or locks the branch (turn it off in the repo's branch protection settings). GitHub shows classic branch protection only to repo admins | 1 |
| `unavailable` | `gh` is not installed or not signed in, GitHub did not answer, or GitHub answered with an error such as a rate limit; the report gives the reason | 1 |
| `unsupported` | The remote is not GitHub, or GitHub does not offer rulesets for this repo. The report lists the steps to protect the branches by hand | 1 |

The exit code follows the final state for every form, except that a write GitHub refused exits 1
even when the final state is `protected` or `unmanaged`. A usage error exits 2. In `conflicting`,
`unavailable`, and `unsupported`, no form writes anything.

The portal shows the same status: a one-time notice on the
[Plans page](plans-portal.md#branch-protection-notice) and a **Branch protection** panel on each
[Home repo card](repositories.md#branch-protection).

## Repo hooks for agents

Agent `git push`, `pull`, `fetch`, `checkout` and `switch` can run outside the sandbox, so the repo
hooks they fire run for agents only in a repo you trust. Your own terminal always runs them.

| Command | Behavior |
| --- | --- |
| `roborepo git trust [path]` | Trusts the repo at `path` (default: the current one), every worktree included, for every installed harness. Prints that agents can then run its hooks, and every file they call, outside the sandbox. Prompts, and runs outside the sandbox: agents cannot trust a repo on their own |
| `roborepo git untrust [path]` | Stops trusting it. Prompts |
| `roborepo git trusted [--json]` | Lists trusted repos by their Git folder. Agents may run it |

The list is a file beside each harness's agent Git hooks (`~/.claude/roborepo-trusted-git-hooks`);
uninstall removes it. Trust needs Git 2.36 or later: older Git cannot list worktrees in the form the
check reads, so every repo stays untrusted. [Claude hooks](claude-hooks.md) describes what an untrusted repo skips.

## GitHub agent identity

The optional `github-agent-identity` package lets Claude, Codex, and OpenCode act on GitHub as a
separate bot account. See [Setup And Daily Use](../guides/setup-and-daily-use.md#let-agents-act-as-a-github-bot)
for the walkthrough and [Claude Hooks](claude-hooks.md#acting-as-a-github-bot) for what it changes.

| Command | What it does |
| --- | --- |
| `roborepo git github setup` | Guided, interactive setup: create the bot account, invite it as a collaborator, create a classic token (`repo` and `read:org`, with an expiry), paste it at a hidden prompt, accept the invite, run `roborepo protect` if needed (it asks), check everything, then enable the package. Reruns skip finished steps, and re-apply the package if one of its files is missing. A failed check does not turn the package on; a package that is already on stays on. A new token is checked before it replaces the saved one, so a rejected token never reaches agents. When GitHub no longer accepts the saved token (expired or revoked), a rerun renews it for the same bot and asks only for the new token; when the token still works but expires soon, never expires, or has the wrong scopes, a rerun offers to replace it ([Renew the bot's token](../guides/setup-and-daily-use.md#renew-the-bots-token)). Run it in your own terminal: agents are denied it so the token never enters a transcript. |
| `roborepo git github status [--json]` | Read-only report on whether the identity is set up and healthy, including a note when the token has 14 days or fewer left or has no expiry date. When it cannot read your own account or the branch protection, it reports "could not be fully checked" rather than healthy, and setup does not turn the package on until every check runs. Agents may run it. |

Each Git host RoboRepo supports has its commands under `roborepo git <host>`; GitHub is the only one
today. `roborepo github setup` and `roborepo github status` are aliases: the same commands, with the
same flags and output.

`roborepo doctor` adds a line for the same check; set `ROBOREPO_SKIP_AGENT_IDENTITY_CHECK=1` to skip
it.

## Guarded feature delivery

These commands validate the current target before running Git or GitHub CLI. They provide narrow
permission entries for workflow skills that deliver an already-pushed feature branch and update
main after it merges.

| Command | Operation |
| --- | --- |
| `roborepo delivery next [--remote <name>] [--base <branch>] [--branch <name>] [--title <title>] [--body-file <file>] [--timeout <seconds>] [--retry-run <run-id>] [--base-result <check>=<fails\|passes>]... [--reset-fixes] [--resolved] [--stacked] [--json]` | Do every delivery step that needs no judgment, then print the one next action as the last line, `next:`. See [The next delivery step](#the-next-delivery-step) |
| `roborepo delivery ci [--wait] [--all] [--timeout <seconds>] [--json]` | Report what CI says about the current branch's open PR at the local commit, or with `--wait` wait until it has a result |
| `roborepo delivery commit --message-file <file> [--json] -- <path>...` | Commit exactly the named paths on the current feature branch (a named folder commits every non-ignored file under it, new files included, each checked like a named file), with the message read from a file in a temp directory or the scratch folder. Other staged changes stay staged and out of the commit. Refuses a protected branch (`main`, `master`, the remote's default branch, `ROBOREPO_PROTECTED_BRANCHES`, the plans branch), a detached HEAD, a merge or rebase in progress, a path outside the checkout or in `.git`, a credential file, and a file with a Git filter set in the repo's own config, which RoboRepo turns off. The repo's commit hooks do not run; the report lists each one with the `git hook run` command to run it |
| `roborepo delivery fetch <remote>` | Refresh heads under `refs/remotes/<remote>/` using a configured remote name |
| `roborepo delivery move-edits --to <worktree> [--json] -- <path>…` | Move uncommitted edits to the named paths into another linked worktree of this repo: stash only those paths, apply them there, and drop the stash entry only after a clean apply. A failed apply keeps the entry and prints its id. When another session's stash push lands just before the drop, so the drop removes that session's entry, the command stores it back and keeps its own entry for you to drop. Refuses a path with no changes, a target that is not a linked worktree, a target with its own uncommitted edits to a named path, and staged changes outside the named paths, which a stash would carry along |
| `roborepo delivery pr-body <body-file>` | Replace the current branch's open PR body with a UTF-8 file in a temp directory or the scratch folder |
| `roborepo delivery pr-open [--title <title>] [--body-file <file>] [--base <branch>] [--json]` | After a plain `git push -u`, check that the remote branch is at the local head, then open a draft PR into the default branch (or `--base`). The title defaults to the first commit's subject and the body to the list of commit subjects. Refuses a remote head that differs, a PR already open for the branch, a base the branch has no commits beyond or no history with, and a protected branch. It never pushes. When the host opens the PR at another commit (a push that arrived meanwhile), or the opened PR cannot be read back, it prints the PR's link with what it could not confirm and exits 1 |
| `roborepo delivery pr-ready` | Mark that PR ready for review |
| `roborepo delivery retry-ci <run-id>` | Rerun failed jobs in a completed, failed or timed-out run at that PR head |
| `roborepo delivery request-review` | Ask each automated reviewer installed on that PR (CodeRabbit today) for a review, once per head commit or again when the last request did not start one, and print how it answered |
| `roborepo delivery review-threads list [--json]` | List that PR's unresolved review threads, reviews, and comments from trusted authors, and only count the rest |
| `roborepo delivery review-threads reply <thread-id> --body-file <file> [--json]` | Reply in one thread, by the id `list` prints, as the agent account. The body file follows the `pr-body` rule. Refuses without an agent account and for a thread that is not on this PR |
| `roborepo delivery review-threads resolve <thread-id> [--json]` | Resolve one thread as the agent account. Refuses without an agent account and for a thread that is not on this PR |
| `roborepo delivery update-main [<remote>] [--base <branch>] [--json]` | Fast-forward the local default branch, or the branch `--base` names, to `<remote>/<branch>` (remote `origin` by default), from any worktree of the repo |
| `roborepo delivery worktree <branch> [<remote>] [--json]` | Create `<branch>` in a new worktree at `<worktree folder>/<branch>`, started from `<remote>/<default>` with no upstream (remote `origin` by default), and print its path, its Git worktree name, and how to open it as a new session. Refuses a branch that exists locally or on the remote, and a folder that exists. Just before it creates the worktree, it [sweeps the other worktrees](repositories.md#when-the-sweep-runs), starting no landing proof or removal after 3 seconds, and prints an `Other worktrees` row (`otherWorktrees` in JSON); a sweep that fails or cannot write never stops it |
| `roborepo delivery post-merge (--plan <id> \| --branch <name>) [--remote <name>] [--base <branch>] [--json]` | After a pull request merges and `update-main` ran: prove the merge landed, check CI, and run the repo's post-merge commands |
| `roborepo delivery wrap-up [--branch <name> [--closed] \| --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]` | After a pull request merges: update main, prove the merge landed, check CI, stop the worktree's dev servers, remove the remote branch, worktree, and local branch, and sweep the repo's other worktrees. With `--closed`, clean up a branch whose pull request [was closed without merging](#cleaning-up-a-closed-pull-request) |

Under a harness sandbox that keeps `.git` read-only (Codex), the commands that write Git data
(`commit`, `fetch`, `move-edits`, `worktree`, `update-main`, `wrap-up`, and the `roborepo plans` commands that
write the store) first check they can. If they cannot, they change nothing and print one message
(with `--json`, the same facts under the error code `SANDBOX_BLOCKED`):

```text
Blocked by the Codex sandbox. Nothing was changed.
Repo:     example-app (~/projects/example-app)
Blocked:  .git/refs, .git/worktrees
Next:     Agent: Run this exact command again with require_escalated. RoboRepo approves it. ...
```

`Next` names who acts: the agent reruns with escalation, or you change one thing (the network,
an SSH remote, an untrusted repo, an "always allow" rule, approvals turned off). An SSH remote on
GitHub needs no change while the GitHub agent identity is on, because agents reach it over HTTPS.

`ci` describes one commit: the local head, at the branch's one open PR. `--wait` reads every 30
seconds and ends at the first final state, or after `--timeout` (90 minutes by default). It ends at
the first failure; `--all` waits for every check instead. A pass or a conflict counts only once a
second read agrees. Checks an automated reviewer posts, such as CodeRabbit's, are left out.

| State | Meaning | Exit |
| --- | --- | --- |
| `passed` | At least one check passed and none failed, at this commit | 0 |
| `pending` | CI was still running when the timeout ended, or when `ci` looked without `--wait` | 2 |
| `failed` | A check failed. Each one comes with its link, whether the base branch fails it too (`failsOnBase`, `null` when that could not be told), how many commits in a row it has failed on (`failedHeads`), and the end of its log | 1 |
| `base-failure` | Every check that failed also fails on the base branch | 1 |
| `conflicting` | The PR conflicts with its base branch | 1 |
| `no-checks` | Two minutes after GitHub showed the commit, no check had started or every one was skipped | 1 |
| `moved` | The branch or the PR is no longer at the commit the command started with | 1 |
| `closed` | The PR merged or closed | 1 |

A log excerpt is the last 60 lines before the failure, for at most five failed checks. It is
untrusted output from the build. When a log cannot be read, the report says so and the failure still
counts. That is the case in Codex: GitHub keeps logs on `blob.core.windows.net` servers, RoboRepo's
network rules for Codex open only `github.com` and `api.github.com`, and Codex ends a command that
contacts any other server. So in Codex `delivery ci` and `delivery next` ask for no log, and each
failed check reads `log not shown`. Open the check's link to read its log.

`review-threads list` returns the text of a comment only when its author is the repo's owner, a member
of its organization, a collaborator, the PR's author, or an automated reviewer RoboRepo knows
(CodeRabbit today). For anyone else it prints a count and links, because an agent may read the result
with no person choosing the comment first. Each HTML comment is replaced by a note that it was removed,
even one shown inside code. A post that holds nothing else is left out, as are a reviewer's own status
posts. `answered` marks a thread the agent replied to last. The command needs the
[GitHub agent identity](#github-agent-identity) and refuses without it: when agents act as you, your
comments and their replies look the same.

`request-review` applies a reviewer only when it has already commented on the PR, so a repo turns
one on by installing it; on a PR opened under a minute ago it waits up to 20 seconds for that first
comment. It posts the reviewer's fixed request comment, waits up to 60 seconds for the reply, and
prints one line per reviewer: `review started`, `rate-limited`, `request not completed`, or `no
answer`. A second run at the same head prints the earlier outcome prefixed `already requested:`
and posts nothing when that request started a review or is still inside its 60-second reply wait.
After a rate limit, a refusal, or no answer within the wait, a second run asks again and prints the
new outcome. Every outcome exits 0, and nothing retries on a timer: re-request by hand, or run the
command again, to ask sooner. It exits 1 only when the PR fails the target checks, or GitHub cannot be reached or refuses a
call, such as for missing permission.
With the GitHub agent identity on, the request comes from the bot account; without it, from you.

`update-main` lets a session working in a linked worktree bring the local `main` up to date after
its pull request merges, without running Git against the primary checkout itself. It fetches the
remote, then fast-forwards and does nothing else: it never switches branches, stashes, resets, or
merges. When the primary checkout or a linked worktree has `main` checked out, Git's fast-forward
runs in that checkout and keeps any local file it would not overwrite; when no checkout has it,
`main` moves through `git fetch <remote> main:main`, which touches no files. It refuses, changing
nothing, when `main` diverged from the remote or a local file (ignored ones included) is in the way
of the incoming commits, and prints why with a command you can run
yourself instead. It asks the remote for its default branch on every run unless `--base` names the
branch, and needs Git 2.36 or later. It reports the old and new commit, or the same as JSON with
`--json` (`status` is `updated`, `up-to-date`, `refused`, or `error`), and exits 1 for a refusal or
error.

`/quick-change-close` and `/plan-close` run three commands after a merge, each as its own shell call:
`update-main`, then `post-merge`, then, once the checks that had to wait for the merge are settled,
`wrap-up`.

`post-merge` runs the commands the repo lists in `.roborepo/post-merge.json` (below). `--branch`
names a quick change's merged branch, and `--plan` a plan in `review/` or `completed/`. It never moves
the base branch and cleans nothing up. Its steps, in order:

| Step | What it does | Stops the run when |
| --- | --- | --- |
| Local base | Fetches the remote's tracking refs and compares the local base with `<remote>/<base>` | The local base does not hold it; run `update-main` first |
| Target | Finds the branch or plan | An unfinished plan owns the branch, or the plan is in another folder |
| Merge evidence, Landing, CI | The same proof as `wrap-up`, against `<remote>/<base>` | As in `wrap-up`; also when a plan in review has no readable branch and no recorded absorbing commit that is in the base |
| Post-merge commands | Runs them from the primary checkout | The local base has commits the remote lacks, or the primary checkout has another branch out, since its files are not the merged base |

Agents run `post-merge` without a prompt, with one exception. When agent permission rules or hooks
differ from what the last update applied, and are not exactly the files on the default branch of the
GitHub repo `roborepo update` recorded, Claude asks you first, and Codex refuses so that you run the
command yourself. A change you merged therefore installs without a prompt; a local edit, a link, a
checkout of another repo, or no answer from GitHub still asks. The check compares files once, before a
shell call starts, so in every harness `post-merge` is refused when it shares a call with any other command, and
`roborepo update` and `roborepo web` when they share one with anything beyond a `cd`, an output
redirect, or a `head`, `tail`, `cat`, or `grep` reading their output. The refusal tells the agent to
rerun the command as its own call, so you are not asked.

`wrap-up` cleans up after a merged pull request, in one command. It does not run the post-merge
commands. `--branch` names a quick change's branch (the default is the current
worktree's), and `--plan` a closed plan. Its steps, in order:

| Step | What it does | Stops the run when |
| --- | --- | --- |
| Target | Finds the worktree and branch | An unfinished plan names the worktree (it names `/plan-close <plan>`), the plan is not closed, or the branch is protected: `main`, `master`, the remote's default branch, the base, or one named in `ROBOREPO_PROTECTED_BRANCHES` |
| Update main | Runs `update-main` | Never: a refusal is reported and the rest is checked against `<remote>/<base>` |
| Merge evidence | Branch mode: the merged pull request for the branch, into the base, at the branch's own commit or a later one (a local branch behind the head holds nothing the merge lacks) | No merged pull request, unless the branch's work is already in the base (below), another base, local commits after its head, or the host could not be asked |
| Landing | Proves the branch's work is in the base, after a squash or rebase too; plan mode verifies the plan's recorded absorbing commit | Not landed |
| CI | Reads the base branch's runs for the merge or absorbing commit | A run failed, or CI could not be read from the Git host. A job the host never started (it had no machine free) does not count when the same job passed on the pull request and the merge changed no files. A cancelled run is not a failure; the row says it was cancelled |
| Dev servers | Sends `SIGTERM` to servers listening from the worktree, never to an agent session | One keeps running, or another agent session is listening from the worktree. The row names the session, and no server is stopped: leave the worktree there or close that session, then rerun |
| Remote branch | Deletes the branch on the Git host when it still exists, and only while it is at the commit wrap-up checked (one atomic step on the host) | Never: one holding commits that did not land is kept, and so is one pushed to after the check (`refused`) |
| Worktree and branch | The guarded cleanup; untracked leftovers move to a new `<repo>-<time>` subfolder of `roborepo scratch wrapup-<worktree>` (deleted 14 days after its last change; never overwritten), then cleanup runs once more | Tracked edits never reached the base. By plan, also when the remote branch was not deleted: a plan records only its worktree, so the worktree and local branch stay for a rerun to find the branch |
| Other worktrees | [Sweeps the repo's other worktrees](repositories.md#when-the-sweep-runs), and names what would free each one it keeps | Never. It runs only once the step above is `ok` or `skipped`, and a sweep that fails reports `skipped` |

A step whose work is already done reports `skipped`, so a rerun is safe. `--dry-run` runs every
check and reports what each changing step would do; it refreshes the remote's tracking refs so its
evidence is current, and changes no branch, worktree, file, or remote. The text report prints one line per step and
says the session is safe to archive only when every step is `ok` or `skipped`, and then only if the
post-merge commands and checks are done too, which this command does not know; `--json` gives
the same as `steps` rows (`ok`, `skipped`, `refused`, `failed`, or `not-run`) and `safeToArchive`.
It exits 1 when a step refused or failed. `post-merge` reports in the same shape.

**Work already in the base.** `wrap-up --branch` also accepts a branch with no merged pull request of
its own when its work reached the base another way, such as through another pull request. The local
branch must exist and have work of its own, the remote branch may hold nothing the local one lacks, and
no pull request for it may be open. The report ends with the `git branch` command that restores the
branch, which works until Git prunes its commits. `post-merge` still requires a merged pull request.

#### Cleaning up a closed pull request

`wrap-up --branch <name> --closed` removes the worktree and both branches of a pull request that was
closed without merging. Nothing landed, so it first proves that the commits can be brought back. It
refuses, keeping everything, unless all of these hold:

- the branch is not a protected one;
- the branch's latest pull request is closed and unmerged, and none is open;
- the Git host still serves its head commit from a reference that outlives the branch (on GitHub,
  `refs/pull/<number>/head`), and that reference can be fetched;
- the local and remote branches hold no commit beyond that head;
- the worktree has no uncommitted change to a tracked file;
- no active or in-review plan names the worktree, and no other agent session is listening on a local
  port from it. A session with no open port is not seen. When the lookup fails, a sandbox hides other
  programs from it, or this system has none, it refuses;
- the worktree is not locked and has no submodules;
- a worktree whose folder was deleted by hand is no longer registered with Git. The refusal prints the
  command that clears it;
- the command runs from outside the worktree.

It then stops the worktree's dev servers, moves untracked and ignored files to the scratch folder that
`wrap-up` uses for leftovers, and removes the worktree, the local branch, and the remote branch. Build
output such as `node_modules` is deleted, not moved. A file that appears after the move keeps the
worktree and both branches. The report ends with the `git fetch` command that restores the branch.
`--dry-run` runs the proof and lists what would move and go. `--closed` does not work with `--plan`.
Without the flag, `wrap-up` and `roborepo git worktrees discard-preview` print this form when they find
a closed pull request.

A repo lists its post-merge commands in the tracked file `.roborepo/post-merge.json`, read from the
fetched `<remote>/<base>`, never from a working tree:

```json
{
  "schemaVersion": 1,
  "commands": [
    { "name": "Re-apply RoboRepo to this machine", "argv": ["roborepo", "update"] }
  ]
}
```

Each `argv` runs without a shell, in order, from the primary checkout. `post-merge` prints each one
before it runs. The text report then names the commands that ran, and each failed one with its exit code
or why it stopped; `--json` adds every command's exit code and last lines of output. A failed command does
not stop the ones after it, but the session is then not safe to archive. A missing file runs
nothing; an invalid one is reported and runs nothing. Commands run on every `post-merge`, so list only
commands that are safe to repeat.

A normal workflow runs `roborepo delivery next` and does what it says. The commands it is built
from stay available on their own: push the feature branch with its upstream
(`git push -u origin <branch>`), open the draft PR with `pr-open`, write the finished PR description
to a file, and update the PR. The body file must
resolve, after symlinks, to a regular file under a fixed system temp location (`/tmp`,
`/var/tmp`, macOS `/var/folders`, or a Windows per-user `AppData\Local\Temp`) or under the
scratch folder (`~/.roborepo/scratch/`), and the `read-secrets` credential denylist must not
name it. `TMPDIR` does not widen that set; on Windows,
`TEMP` is accepted only when it names an `AppData\Local\Temp` folder. The command opens the file
and rechecks its identity before reading. On Linux that check uses the kernel's path for the open
file and refuses a path swapped mid-check; on macOS and Windows it narrows that window but cannot
close it.

```sh
roborepo delivery pr-open --body-file /tmp/pr-body.md
roborepo delivery ci --wait
roborepo delivery pr-body /tmp/pr-body.md
roborepo delivery pr-ready
```

#### The next delivery step

`roborepo delivery next` is the one command an agent runs to deliver finished work: before the first
edit, after each commit, and after each push. Each run reads where the branch stands, does the steps
that need no judgment, and ends on one line that says what to do next. A second run at the same
state changes nothing.

When the run starts to wait for CI it says so in one line on stderr, then prints nothing until CI has
a result.

| Where the branch stands | What the run does itself |
| --- | --- |
| Primary checkout, protected branch, or detached HEAD | Nothing, unless `--branch <name>` is given: then it creates that branch in a new worktree, as `delivery worktree` does |
| Feature branch, not pushed | Changes nothing. It lists the uncommitted paths, or the target repo, base, and outgoing commits. For a branch with commits it also asks the host whether the branch is built on another open pull request, and if so ends on `stop` with cause `stacked` |
| Pushed, no pull request | Opens the draft pull request (`--title`, `--body-file`, `--base`) and asks its automated reviewers for a review |
| Pushed, pull request open | Updates the body when `--body-file` differs, then waits for CI, up to 90 minutes or `--timeout` seconds |
| CI failed because a first attempt ran out of time, or the host had no machine for it | Waits for every check, restarts that run once, and waits again. When someone also cancelled the whole run, nothing is restarted and it ends on `stop` with cause `retry-spent` |
| The pull request conflicts with its base | Fetches and merges the base in. A merge with conflicts is left in progress |
| Only the remote branch has new commits | Fast-forwards the local branch, once per run, then waits at the new commit |

It never pushes, never rebases, never merges into the base, and never aborts a merge. It makes no
Git write over uncommitted edits to tracked files, and none once the checkout is on another branch
than the one the run began on. The paths it lists are relative to the folder it ran in. A run that
restarts a check near its `--timeout` can end up to about a minute and a half after it, so pass a
timeout that leaves that much room below the harness's command limit.

| `next:` action | Meaning | Exit |
| --- | --- | --- |
| `continue` | CI passed at the pushed commit. Also printed, with exit 1, when the only failures are ones the base branch has too, or when no check started: neither is a pass | 0 or 1 |
| `wait-again` | CI is still running, the branch moved twice in one run, a restarted run has not shown as started yet, or the host reports a conflict that merging the base here does not show: run the command again | 2 |
| `start-worktree` | Run it again with `--branch <name>` to create a worktree | 1 |
| `enter-worktree` | The worktree exists: move the session into the folder it prints. OpenCode may also work there by path without moving. Codex can do neither, so it stops and names the folder for you to open. Nothing is edited in the primary checkout | 1 |
| `edit-here` | This worktree is ready for the work | 1 |
| `commit` | Uncommitted paths are listed: commit your own. On a pushed branch only edits to tracked files and staged paths hold the run here; untracked files are listed and left alone | 1 |
| `push` | The target repo, base, and outgoing commits are listed: push with a plain `git push -u` | 1 |
| `fix` | A check failed: its log excerpt is printed above | 1 |
| `check-on-base` | The host cannot say whether a failed check fails on the base branch too: run it there and answer with `--base-result <check>=<fails\|passes>` | 1 |
| `resolve-conflict` | The base merge stopped on the listed paths: resolve them, then run with `--resolved`, which stages those paths and concludes the merge | 1 |
| `sync-head` | The local and remote branches each have commits the other lacks | 1 |
| `stop` | Report and end. Its cause is one of `closed`, `cancelled`, `retry-spent`, `fixes-spent`, `ci-timeout`, `other-wait`, `host-refused`, `stacked` | 1 |

A refusal (no remote, an unknown remote, a host that does not answer) also exits 1, with
`Refused: <reason>` and no `next:` line. With `--json` a refusal prints
`{ "ok": false, "status": "error", "reason": "<reason>" }` instead, with none of a result's other fields.

A check that fails on four commits in a row ends on `stop` with cause `fixes-spent`; the count
survives sessions, and `--reset-fixes` clears it when the user says to try again. A wait that has
lasted three hours at one commit, counted from the first wait after the last result CI gave there, ends on `stop` with cause `ci-timeout`. `--retry-run <run-id>`
restarts a failed first attempt the agent judges to be a runner or network error. `--remote`,
`--base`, `--timeout` and `--stacked` are carried into every `roborepo delivery next` command the run prints, except a `--base` that names the branch the command is for; the
`--branch <name>` command carries `--remote` alone. `check-on-base` prints a check's bare name
where that names one failing check and needs no quoting, and its `workflow / name` label, quoted,
otherwise; a quoted command is one Codex asks the user to approve.

Before it prints a push, it records the remote's default branch in `refs/remotes/<remote>/HEAD` when
that is missing, because the push hook asks about a push it cannot compare with the default branch. A
recorded value is left alone. When the remote names none, the push is still printed, with a note that it
may wait for your approval. The exception is a branch not yet pushed whose base is not known: the command
refuses, so pass `--base <branch>`.

A stacked branch is one built on another branch whose pull request is still open, so the two have to
merge in order. Before the first push of one, the run ends on `stop` with cause `stacked`, names that
pull request, and prints how to add the work to it instead. When that branch is checked out in the primary
checkout, or there are several such pull requests, the agent asks you. Pass `--stacked` when you want the stack,
or when the other branch is a long-lived one that work starts from. It does not change the pull
request's base, which is the default branch unless `--base` names another, and it has no effect once
the branch is pushed. A branch in `ROBOREPO_PROTECTED_BRANCHES` never counts as the other pull
request. When the host does not answer for a branch, the run says so and that branch does not hold up the push; another
open pull request it did find still does. A stack is missed when
the other branch gained commits after this one left it.

`--json` prints one object in place of the text. Programs may rely on these names and values:

| Field | Value |
| --- | --- |
| `stage` | `primary`, `not-pushed`, or `pushed` |
| `ciState` | `null` when CI was not read, else `passed`, `failed`, `base-failure`, `conflicting`, `no-checks`, `pending`, `moved`, or `closed` |
| `action` | An action from the table above |
| `cause` | `null`, a `stop` cause, `base-failure` or `no-checks` on a `continue` that is not a pass, or `name-in-use` on `start-worktree` |
| `next` | The sentence the `next:` line prints |
| `commands` | The commands that sentence names, in order |
| `head` | The local commit |
| `pullRequest` | `null`, or `{ number, url }` |
| `reviewers` | One entry per automated reviewer asked in this run |
| `failing` | The failed checks, each `{ check, workflow, runId, attempt, failsOnBase, failedHeads, logError }`; `logError` is `null`, or why the check's log excerpt could not be shown |
| `worktree` | `null`, or `{ path, name, branch }` for a worktree the run created or found; `name` is its Git worktree name |

GitHub operations require one matching HTTPS or SSH GitHub fetch and push repository on the
current branch's configured upstream remote. Its upstream branch must match the current local
branch. The branch must differ from GitHub's default branch, and exactly one open PR must match
the local head commit, branch, and repository. Fork PRs fail validation. A retry also verifies the
run ID, repository URL, branch, head commit, completion state, and that the run failed or a job in it
ran out of time. It exits once GitHub shows the new attempt, or after a minute with a message that it
has not appeared yet.

GitHub shows a job it had no free machine for as cancelled. `delivery ci` marks that job `never
started: the host had no machine for it` (`noMachine` in JSON), so it can be retried once, while a job
a person or a newer push stopped is only reported. When someone also stopped the run that job was in,
`retry-ci` refuses it and starts no new attempt.

Fetch accepts a configured remote name that forms a valid tracking-ref namespace. Its
explicit refspec and empty refmap keep updates within that remote's tracking namespace. Tags
and local branches retain their existing values. Extra options, URLs, and refspec arguments fail
validation.

A refusal prints the mismatched target or disallowed operation and exits unsuccessfully.
Separately authorized raw commands follow their existing permission policy. GitHub login and
network access remain prerequisites.
