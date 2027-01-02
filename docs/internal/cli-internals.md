# roborepo CLI Internals

How the `roborepo` command is built, for people changing it. The user-facing command reference is
[roborepo CLI Commands](../user/reference/roborepo-cli.md).

## Modules

`roborepo` is a Node program invoked through the `bin/roborepo` shim. `scripts/cli/main.mjs` is a
thin composition root; commands are declared as JSON under
`manifests/platform/cli/command-definitions/` and implemented in modules under `scripts/cli/`:

| Module | Owns |
| --- | --- |
| `scripts/cli/skills.mjs` | `skill adopt`, `skill inspect`, `skill native`, `skill export-to-project`, `skill link-project` |
| `scripts/cli/skill-inventory.mjs` | read-only skill inventory used by `skill inspect` and `/agents` source popups |
| `scripts/cli/run.mjs` | `run`, `agent-run` |
| `scripts/cli/scratch.mjs` | `scratch <name>`: hands out a folder in the `scratch` retention store and prunes the store by its policy on every call |
| `scripts/cli/guarded-file.mjs` | the guarded read behind `delivery pr-body` and `case-study save`, and the guarded create behind `plans show --out`, commands agents run unprompted outside the sandbox: accepted folders, the credential denylist, link and swap checks |
| `scripts/cli/package-setup.mjs` | setup a built-in package asks for when it turns on, as its manifest's `"setup"` describes it (kind, wording, `setting`): checking that field, the registry of settings a setup may write (today `case-study.destination`, from `modules/case-study/settings.mjs`), which setups are still to do after an enable, the terminal prompt, the line printed where nothing can ask, the value a row shows, and the save |
| `scripts/cli/case-study.mjs` + `modules/case-study/` | `case-study config\|where\|save`. The CLI file owns arguments, the state-root check, reading the draft, and the printed report; the module owns `<stateRoot>/case-study/settings.json`, resolving a repo's folder, the filename, the save, and the `written.json` ledger |
| `scripts/cli/browser.mjs` + `scripts/cli/browser/` | `browser probe\|run`: package gate, provider contract and validation, Playwright and stub providers, evidence store, local-service lifecycle |
| `scripts/cli/mcp.mjs` | `mcp add` (registration with every MCP-capable harness) |
| `scripts/cli/presets.mjs` | `library` / `package manage` (one shared `packageLibrary` execution preset), `bundle status\|apply\|check\|remove` |
| `scripts/cli/package-state.mjs` | the only reader and writer of `~/.roborepo/enabled-packages.json` (selected roots, the effective set, version-1 upgrade reads) and the machine-local `~/.roborepo/applied-packages.json` (packages RoboRepo installed, so reconcile can remove one that left the effective set); both carry a `sources` map naming each listed package's source |
| `scripts/cli/package-service.mjs` | the package service: source management, available/installed/active state, install, update, remove, and the package view the CLI and portal share. CLI handlers and portal routes call it rather than reading sources, the lock, or the store |
| `scripts/cli/package-source-command.mjs` | `package install\|update\|remove` and `package source list\|add\|remove\|enable\|disable\|refresh\|info\|trusted`: argument parsing, confirmation prompts, output, exit codes |
| `scripts/cli/add.mjs` | `add skill <folder\|github-url>`: writes a workspace package (through `scaffoldPackage` in `packages.mjs`) or installs from a repo (through `installWithConfirmation`), turns it on, and prints the receipt. See [package-sources.md](package-sources.md#roborepo-add-skill) |
| `scripts/cli/package-sources.mjs`, `package-source-adapters.mjs`, `package-source-git.mjs` | `<stateRoot>/package-sources.json`, the source adapter contract, and the bundled, path, and git adapters |
| `scripts/cli/package-lock.mjs`, `package-install-store.mjs` | `<stateRoot>/packages/package-lock.json` (one provenance record per installed package) and the managed store under `<stateRoot>/packages/` |
| `scripts/cli/package-graph.mjs` | pure dependency-graph helpers (required closure, `requiredBy`, `recommendedBy`, `requires` cycles) shared by packages and install bundles |
| `scripts/cli/bundle-selection.mjs` | install bundle roots and effective set over `presets.json` and `~/.roborepo/presets/state.json` |
| `scripts/cli/initialize.mjs` | `init` — orchestrates setup, harness discovery, the Package Library handoff, and apply |
| `scripts/cli/initialization-state.mjs` | reads/writes `<stateRoot>/initialization.json`; owns the missing / in-progress / complete distinction |
| `scripts/cli/first-run-routing.mjs` | decides whether a bare `roborepo` enters `init`; pure function of (argv, phase, tty) |
| `scripts/cli/telemetry.mjs` | `web`, `telemetry install\|enable\|disable\|status\|report\|export\|backup\|purge\|capture` |
| `scripts/harnesses/transcript-locate.mjs`, `scripts/harnesses/transcript-parse.mjs` | harness-neutral transcript search and parsing for telemetry capture; each provider adapter supplies its own transcript root and filename rule |
| `scripts/cli/telemetry-analyze.mjs` | the report object: ranked actions, setups, change verdicts, sessions, spikes, token contributors, usage windows |
| `scripts/cli/portal-server.mjs` + `portal/` | loopback-only web portal routes and static assets |
| `scripts/cli/protect.mjs` | `protect`: argument parsing, the printed report, exit codes, and doctor's one-line form (`--doctor`, run directly by `scripts/doctor.sh`) |
| `scripts/cli/paths.mjs` | shared `repoRoot` / `sharedSkillsDir` |
| `scripts/cli/skill-lib.mjs` | shared Node core (zip, prompts, symlink helpers) |

The CLI uses only `node:` built-ins — no external `zip`/`unzip`/`ln` — so it runs on macOS, Linux,
and Windows (Git Bash). The one exception is the git package source, which runs `git` to fetch a
repository at one commit; RoboRepo already requires Git.

Package sources, the lock, the store layout, and the service's exit codes are documented in one
place: [Package Sources, Provenance, and the Install Store](package-sources.md).

The lifecycle verbs dispatch to `scripts/install/main.sh`, `scripts/doctor.sh`, and
`scripts/verify-install.sh`. Most maintainer-only scripts (`test-*.sh`) are intentionally not
exposed through `roborepo`; `skill sync-global` and `config rules` are, because shared-skill and
generated-rule editing are documented maintainer workflows.

## Browser Commands

`roborepo browser` is a core namespace whose feature is still package-owned: `scripts/cli/browser/gate.mjs` refuses both commands unless `feature-verification` is
effective (`effectiveEnabledIds`).

`scripts/cli/browser.mjs` only orchestrates: gate, parse, prune evidence, start or reuse the local
service, call the provider, validate, print. A provider that throws (a scenario that does not load,
a browser that does not launch) becomes a `blocked` run or an unavailable probe, so `--json` output
is always a result. Once the result is printed the command exits, so a timed-out script scenario
that still holds its own timers cannot keep it running. The pieces it calls:

| Module | Role |
| --- | --- |
| `browser/result.mjs` | The contract: status values, `statusFromChecks`, and validators. `passed` requires at least one executed check and no failed one; every artifact path must exist. The CLI validates every provider result before printing it. |
| `browser/providers.mjs` | Static map of providers. `playwright` is the default; `stub` answers from a JSON fixture and is selectable only with `ROBOREPO_BROWSER_STUB=1`, for tests. |
| `browser/playwright-resolve.mjs` | Finds Playwright: the scenario's project first, then the project the command ran from (so a scenario kept in a scratch folder still finds it), then the same places in the primary checkout when either sits in a linked Git worktree (read from the worktree's `.git` file and `commondir`, since a fresh worktree has no `node_modules`), then `<stateRoot>/browser/tools/`. Builds the install command (version pinned to this repo's `@playwright/test` devDependency) and checks Playwright's browser cache, without launching, for the headless shell and ffmpeg at the exact revisions the resolved `playwright-core`'s `browsers.json` pins (a headless launch and a recording use those; the full browser need not be installed). |
| `browser/playwright-spec.mjs` | Runs a project test file with the project's runner and config (`--reporter=json`, `--update-snapshots=none`, `--trace=on` when asked), maps tests to checks, moves the runner's own output into the evidence store, and copies any attachment outside it (a committed snapshot baseline). Stops the runner with SIGINT, which Playwright treats as a graceful shutdown that also stops the config's `webServer`. |
| `browser/playwright-script.mjs` | Runs a script scenario in one browser context, with recording and tracing configured before the script starts and their scratch files (`tracesDir`, video) kept in one owned temp directory. |
| `browser/evidence.mjs` | Flat per-run file names in the `browser-evidence` retention store; prunes by the store's policy before a run writes. |
| `browser/local-service.mjs` | Reuses a URL that already responds; otherwise starts `--serve` in its own process group and stops only that group, even after the shell that led it has exited. |
| `browser/owned-resources.mjs` | Stop functions for everything a run started (the `--serve` group, the test runner, temp directories), called on SIGINT/SIGTERM to the CLI so an interrupted run strands nothing. They run newest first and each is awaited, so the test runner exits (and stops writing into its temp directory) before that directory is removed. |

A second real provider is another entry in `providers.mjs` returning the same shapes; it must pass
`scripts/test/browser-contract-check.mjs` unchanged. Scenario files are provider-specific and are
not expected to port.

## First-Run State

`roborepo web` and `roborepo init` share one bootstrap, `ensureInitialized()`, which creates the
workspace/state roots, refreshes harness discovery, and records initialization. The record at
`<stateRoot>/initialization.json` is the only thing that distinguishes a never-initialized install
from a finished one — directory existence is not evidence, since `setup` can create the workspace on
its own. An interrupted first run is resumable; a completed one re-runs as a no-op report.

`first-run-routing.mjs` sends only a bare, interactive `roborepo` into `init`. Explicit commands
always run regardless of initialization state, and a bare non-interactive invocation goes to the
normal menu so automation is never dropped into a wizard it cannot answer.

The install-time file operations (root config baselines, command links, hook links, Codex rules)
have no user-facing verb: `roborepo update` re-applies them and `roborepo uninstall` reverses them.
The internal `roborepo bundle` verb exists only for `scripts/install/main.sh` and back-compat
scripts, and is intentionally absent from the usage and menu.

Bundles follow the same rule as packages: `selected[]` in `~/.roborepo/presets/state.json` holds
the bundles that were chosen, and a bundle's `requires` in `presets.json` (`telemetry` requires
`hooks`) is applied through it without being recorded. Apply, `bundle check`, and hook readiness
act on the effective set. `bundle remove` of a bundle another selected bundle requires leaves it
applied and says so; `bundle status` marks such a bundle `required by <bundle>`, and a failing
`bundle check` names the missing rows. Every bundle listed in `selected[]` is read as a choice,
whatever the file's `schemaVersion`; writes store `schemaVersion: 2`, which no reader branches on.

The `telemetry` bundle is selected only by `bundle apply telemetry`. `roborepo telemetry install`
and the Settings telemetry toggle record no bundle, because the telemetry package wires its own
capture hooks; turning telemetry off drops a `telemetry` root that `bundle apply` recorded.

A failing `claude mcp add` returns `ok: false` from the Claude MCP adapter instead of exiting.
Package enable reports the package `blocked`; `roborepo mcp add` and `mcp apply` exit with the
Claude CLI's status.

## Portal Startup

`roborepo web [--detach] [--no-open] [--port <n>]` (default `4317`) runs the bootstrap above, then
starts the portal on `127.0.0.1`. `--detach` forks it into the background and writes
`~/.roborepo/portal/server-<port>.pid`.

Before binding, it probes an occupied port through `/api/portal/status`, which reports a content
hash of the served portal source. A portal running current code is reused. One that is alive but
running code from before a `git pull` — a detached server outlives the CLI invocation that started
it, and Node never re-reads changed `.mjs` files — is killed and restarted on the same port. An
unhealthy or unrecognized listener on the default port makes the new server pick a fallback port.

See [Portal Architecture](portal-architecture.md) for page, route, and mutation-token internals.

## Telemetry Capture Internals

The capture hooks are package-owned (`globals/packages/telemetry/hooks-{claude,codex}.json`).
Enabling the telemetry package through the portal or CLI installs the hooks, turns on the
`telemetry-audit` package with it, and writes `~/.roborepo/telemetry/state.json {enabled:true}` in the
same operation.
Each `<harness>.jsonl` spool is capped at ~25 MB: when exceeded, the oldest records are dropped and
the newest ~70% kept. Cursors live under `~/.roborepo/telemetry/collector/`: transcript parse offsets
and `delta_tokens` totals, one per session and transcript, and per-session phase-inference activity,
the cached config snapshot id, and tool-call start stamps. They form the `telemetry-collector` retention store: files untouched for 30
days are pruned whenever a session starts (`pruneCollector()` in `telemetry-capture.mjs`).

MCP tool attribution (`mcpServerOf()` in `scripts/harnesses/transcript-parse.mjs`) recognizes only
the prefixed wire name (`mcp__<server>__<tool>`). A bare tool name with no prefix is attributed to
the native group.

For demos, `node scripts/cli/telemetry-seed-demo.mjs` writes synthetic
sessions to a dedicated `spool/demo.jsonl`, picked up alongside real spools; rerun with `--clear` to
remove it. It never touches the real `claude.jsonl` / `codex.jsonl` spools.

The capture record schema, markers, experiments, and the JSON report are documented in
[Telemetry](../user/reference/telemetry.md).

## Git host calls

Each Git host RoboRepo talks to is a **forge provider**: an adapter under
`modules/forge/providers/<id>/` with a manifest (`provider.json`: hosts, CLI and its identity
variables, agent package and state folder, command namespace, network domains) and the capabilities
it implements. GitHub is the only shipped provider. Code outside a provider asks the registry for the
provider that serves a repo's host and checks the capability it needs, so it never names a host.
Only a provider's own folder runs its CLI (`gh` for GitHub), so the timeout, the disabled prompts,
and the error mapping live in one place per provider.

| Module | Owns |
| --- | --- |
| `modules/forge/contract.mjs` | The capability vocabulary (`repository`, `agent-identity`, `branch-protection`, `pull-requests`), the methods each requires, and manifest validation. A provider declaring a capability without its methods is refused at load |
| `modules/forge/registry.mjs` | The shipped providers, and `listForgeProviders`, `forgeProviderById`, `providerForHost`, `providerForRepositoryId`. Each takes an optional `providers` list so tests can pass a fake (`scripts/test/fixtures/forge-fake-provider/`) |
| `modules/forge/manifests.mjs` | The shipped providers' manifests without their adapters, for low-level modules the adapters import themselves (`modules/repositories/git-exec.mjs`), where importing the registry would be a cycle |
| `modules/forge/index.mjs` | `forgeClient(host)`: the repository client for a host, or `{ supported: false }` for a host with no provider |
| `modules/forge/agent-identity.mjs`, `agent-identity-findings.mjs` | The provider-neutral bot account reader: states, expiry warnings, package-state findings, over the provider's `agent-identity` methods |
| `modules/forge/protection.mjs`, `protection-report.mjs` | Reading and applying branch protection through the repo's `branch-protection` capability, and the shared report shape |
| `modules/forge/providers/github/` | The GitHub provider: `client.mjs` (the `gh` runner and REST calls, mapping a failed call to an HTTP answer or `unavailable`; this includes the reads of the default branch's `.github/workflows/` folder and of each workflow file's text, which limit required checks to workflows that name the `pull_request` event, plus code scanning's default setup), `agent-identity.mjs` and `agent-identity-guide.mjs` (token, scopes, `hosts.yml`, collaborator access, CA bundle, author file, setup pages), `protection.mjs` and `protection-policy.mjs` (rulesets, classic protection, Actions-derived required checks), `pull-requests.mjs` (the calls `roborepo delivery` makes) |

`modules/delivery/operations.mjs` finds the remote's provider with `repository.parseRemote` and
calls its `pull-requests` methods.

These serve `roborepo delivery ci`, `retry-ci`, and `review-threads list`:

| Method | Returns |
| --- | --- |
| `pullRequestChecks` | The pull request's state, head, base, whether it merges cleanly, and every check at the head. |
| `commitChecks` | The same checks for one commit of the base branch |
| `jobLog` | One finished job's output, ending at its last error when it marks one |
| `stoppedJobs` | The run's jobs the host itself stopped: `timedOut` at their time limit, `noMachine` because no machine was free |
| `reviewThreads` | Review threads, reviews, and conversation comments, each author with their standing in the repo |

| Module under `modules/delivery/` | Owns |
| --- | --- |
| `ci-status.mjs` | The states, the wait loop, the base comparison, and log excerpts. It keys a check by workflow, event, and job, so one job name run by two events is two checks. It takes its clock and providers as arguments, so tests run without waiting |
| `next-action.mjs` | `roborepo delivery next`. `nextAction(facts)` is a pure function from the facts of one read (the kind of checkout, how the local and remote branches relate, a merge in progress, the CI report, counts, elapsed time) to one action or one internal step; `deliveryNext` loops: read the facts, ask `nextAction`, perform a step (worktree, pull request and review request, CI wait, restart, base merge, fast-forward) and read again, or return the action. The sentence each action prints lives beside it in one table, `SENTENCES`, so changing what an agent is told is one line with a test (`scripts/test/delivery-next-check.mjs`), not a rule edit |
| `ci-record.mjs` | One record per pull request: the last read of a live wait, how many commits in a row each check has failed on, when the wait at the current commit began, counted again after each result there (the three-hour stop), and an agent's answers about whether a check fails on the base, each kept with the base commit it was run on |
| `review-threads.mjs` | The trust rule for comment text |
| `agent-account.mjs` | The agent's own account, or null when agents act as the user |
| `follow-up.mjs` | The turn hooks' decision and the claim ([Hooks Internals](hooks-internals.md#pull-request-follow-up--userpromptsubmit--stop)) |

GitHub reports a job that ran out of time, or that it found no machine for, as `cancelled`, the same as
one a person stopped. A job stopped while still queued has no runner and no steps either, so only the
job's annotation tells them apart, and the GitHub provider reads it:

| What ended the job | Annotation | Run's conclusion |
| --- | --- | --- |
| Its time limit | `has exceeded the maximum execution time` | `cancelled` |
| No machine free | `was not acquired by Runner` | `failure` |
| A person | `The run was canceled by @<login>` | `cancelled` |
| A newer push | `Canceling since a higher priority waiting request` | `cancelled` |

`retry-ci` accepts a failed run, and a cancelled one only when a job in it timed out. So when a person or
a newer push stopped a run that also had a job with no machine, it is refused.

Two more methods exist for review requests:
`readConversation` returns a pull request's opened time, its commits with their commit times, and
its conversation comments (author, body, time, and whether the calling identity wrote it), its
submitted reviews (author, the commit each was submitted on, and time), and
`comment` posts a conversation comment. `modules/delivery/review-requests.mjs`
(`roborepo delivery request-review`) calls both and hands the comments to each reviewer provider
under `modules/delivery/reviewers/` (CodeRabbit today). A reviewer provider is pure: `assess(comments, headCommittedAt, now)` says
whether its reviewer is installed and has been asked since the head commit, returning `retry` when
that request was rate-limited, refused, or unanswered for 60 seconds, so the command asks again;
`classifyReply` reads its answer,
and `requestText` is the fixed comment posted. A provider with a `badge` also has
`reviewed(conversation)`, true once it has reviewed the pull request at any commit; the read-only `reviewBadges` collects those badges for `roborepo plans report`'s
session title, and says when the Git host could not be reached so the report can ask for a plain rerun. Adding a reviewer adds one module to the `PROVIDERS`
list; adding a Git host gives it the two forge methods.

`branchStatuses` serves the portal's Home rows: one query per repo returns each worktree branch's pull
request, its state, and its CI result (see Repository Overview Aggregation in
`docs/internal/portal-architecture.md`).

Five more `pull-requests` methods serve `roborepo delivery post-merge` and `wrap-up` after a merge:
`findMergedPullRequests` (the merged pull requests whose head is a branch, with their merge
commit), `commitCheckRuns` (the CI runs for one commit), `runJobs` (one run's jobs, and whether each
ever got a machine), `deleteBranch` (returns `deleted`, or
`already-gone` when the host has no such branch), and `headReference` (the reference that keeps a pull
request's head once its branch is deleted, with the commit the host serves there, or null when the host
keeps none). A close runs three commands, each in its own
module under `modules/delivery/`:

| Command | Module | Runs |
| --- | --- | --- |
| `update-main` | `update-main.mjs` | The base fast-forward |
| `post-merge` | `post-merge-commands.mjs` | The shared proof, then the repo's `.roborepo/post-merge.json` |
| `wrap-up` | `wrap-up.mjs` | `update-main`, the shared proof, then `stopCheckoutServers` or `stopPlanServers`, the remote branch, `cleanupWorktrees` with the scratch store for leftovers, then `sweepOtherWorktrees` |

`merged-change.mjs` holds the shared proof (target, merged pull request, landing through
`inspectBranchLanding` and `planLanding`, and CI) and the report. A failed run does not refuse when each
of its failed jobs never started and passed on the pull request at a commit with the same Git tree: the
host had no machine for it, so nothing ran, and a merge changes no result when it changes no file.
Given a `remote`, which only `wrap-up` passes, the proof also accepts a branch with no merged pull
request whose work `inspectBranchLanding` finds in the base. The local branch must exist, the remote tip
must be its tip or an ancestor, and no pull request may be open. Both forms of `wrap-up` first refuse a
branch `isProtectedBranch` names, the same list the push guard holds; `post-merge` deletes nothing, so it
does not.

`wrap-up --closed` replaces the shared proof with `closed-change.mjs`, since nothing landed. `proveClosed`
needs the pull request closed, its `headReference` fetched and equal to its head, both branch tips
within that head, and no tracked edit; a null reference refuses. The order then keeps any file from
being deleted unseen: stop servers, which `requireComplete` holds back unless the look for agent sessions is complete
and finds none, move untracked and ignored files to scratch (`leftovers.mjs`, shared with the landed cleanup), take
the discard preview, refuse if it lists anything but build output, apply that receipt, delete the remote
branch at the proven commit, and print the restore command. A session
lookup that failed, for all listeners or for one that still runs, or that a sandbox kept from seeing
other programs (`unread` from `modules/developer-runtime/stop.mjs`), counts as unsupported and refuses.
`closedCommandFor` in `scripts/cli/worktree-cleanup.mjs` gives `discard-preview` its suggestion, and
gives none when the host cannot answer.

`post-merge` never moves the base:
the push guard compares the permission files before the command starts, so a command that brought the
merged files in itself would install them unchecked. For the same reason `wrap-up`, which does update
the base, never runs the repo's commands. Their `deps` option replaces the forge, server, and state
hooks in `scripts/test/delivery-post-merge-commands-check.mjs`, `delivery-wrap-up-check.mjs`, and
`delivery-wrap-up-closed-check.mjs`. The `roborepo protect` command, doctor, and the portal's
`/api/repositories/:id/protection` routes all call `readProtection` and `applyProtection` in
`protection.mjs`, so the three report the same state. The shared commands
`scripts/cli/forge-identity.mjs` (status, doctor) and `scripts/cli/forge-setup.mjs` (guided setup)
take a provider id; each provider's command definitions (`roborepo git <commandNamespace> setup |
status`) pass it.

The protected-branch hooks import only Node built-ins, so they keep an inline `HOST_CLIS` table, one
entry per provider; `scripts/test/forge-provider-parity-check.mjs` keeps each entry equal to its
manifest. `scripts/test/forge-host-scoping-check.mjs` checks that every provider's package Git
config and config patches name only that provider's hosts and variables.

## Tests

`scripts/test/test-cli.sh` smoke-tests the subcommands against throwaway temp repos and touches no
global state. It covers skill link-project/sync-global/inspect/prune/uninstall/conflict, `package dev`
scaffolds, the native escape-hatch guide, the audit check, export/override/firewall/self-pollution
guards, slash-command render checks, `package manage`/`bundle` onboarding/apply/remove/status,
`telemetry` enable/status/report, `run`, `mcp add` dry-runs plus real Codex/Claude writes against a
throwaway harness root, lifecycle/rules dispatch, and menu fallback.

## Worktree cleanup transactions

CLI and portal adapters in `worktree-cleanup.mjs` call shared repository policy. The ownership is:

| Module | Responsibility |
| --- | --- |
| `worktree-artifacts.mjs` | Shared ignored-artifact discovery and shape rules |
| `worktree-preservation.mjs` | Coherent index/filesystem absorption proofs using temporary objects |
| `worktree-discard.mjs` | Raw loss inventory, receipt issuance, and rechecks |
| `worktree-removal.mjs` | Intent-before-mutation, checkout removal, empty-folder tidying, branch retirement, bounded log |
| `worktree-leftovers.mjs` | Registrations whose folder is gone, and unregistered folders |
| `empty-folders.mjs` | Deleting empty folder trees and parents with `rmdir`, so a file written meanwhile survives |
| `landing-proof-times.mjs` | When each worktree's landing was last checked, which orders a time-limited sweep |
| `worktree-transactions.mjs` | Transaction persistence, receipt consumption, and pruning |
| `worktree-cleanup-lock.mjs` | Per-repo cleanup lock and shared store lock |
| `worktree-legacy-recovery.mjs` | Exact-object migration inventory, approved deletion, backup restoration |
| `worktree-snapshot.mjs` | Preservation inventory and legacy snapshot listing, reading, verification, restore |

`modules/delivery/other-worktrees.mjs` runs the automatic sweep for `wrap-up` and `delivery worktree`
and words its row. It never throws, so it cannot fail the command it runs beside. Both callers pass
the remote default branch they fetched, because a clone without `origin/HEAD` would otherwise be
checked against the local base. A receipt with `keepBranch` skips branch retirement and deletes its
transaction at once: a record left behind would let a later `cleanup --remove` delete the branch.

A receipt is a transaction in `previewed` state, with a 24-hour expiry. Applying checks repo,
checkout identity, scope, tip, base and content under the repo cleanup lock, stops selected servers,
and checks again. `leftovers` reproves committed landing. A matching receipt or a fresh preservation
fingerprint authorizes forced checkout removal. The record moves through `applying` and
`checkout-removed`; intent must be written before mutation. Expected-tip branch retirement has its
own outcome. A successful operation deletes the transaction. Retry never uses the removal log as
authority and refuses moved branches, occupied branches, and recreated checkouts.

Transactions contain no file bytes or Git refs. Per-path digest detail over 2 MiB compacts to group
digests. The file set is bounded to seven days and 5 MiB. A pruned receipt cannot be consumed.
A state-root lock with a bounded wait serializes transaction writes, pruning, log append and
compaction, and maintenance resets of both stores. The log keeps 30 days and 2 MiB. Callers must
stop writers before the final checkout check because editors do not take the cleanup lock. A
crash during stale-lock recovery can leave a `.lock.recover` marker. Remove that marker only after
confirming that cleanup and maintenance are idle.

Legacy snapshots are version-1 commits under `refs/roborepo/worktree-archives/<uuid>`, with a tip
parent and manifest plus index/tracked/untracked/ignored payload trees. Production no longer writes
them. Restore materializes raw blobs into a fresh detached checkout, rebuilds the index, and verifies
every captured entry without disposable pruning. Migration proves each layer independently of the
snapshot parent and deletes only exact object identities covered by the approved inventory digest.
