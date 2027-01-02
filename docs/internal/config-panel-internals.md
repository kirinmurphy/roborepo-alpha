# Config Control Panel Internals

How the `/agents` panel and `roborepo package manage` are built, for people changing them.
User-facing behavior is in [Config Control Panel](../user/reference/config-control-panel.md).

## State Snapshot

`readConfigSnapshot()` (`scripts/cli/config.mjs`) assembles the state both the web view and the
terminal flow render from. `buildBehaviorView()` maps that snapshot onto the panel's sections.

Each snapshot package carries `selectable`, `selection` (`selected`, `required`, or `off`, from
`packageSelectionStates` in `package-state.mjs`), `recommends`, and the inverse `requiredBy` /
`recommendedBy` lists. `buildBehaviorView()` omits packages whose `presentation.visibility` is not
`catalog` from the normal rows. Each package row carries `requires[]`: its transitive required
packages as references (`id`, `label`, `active`, and the `inspect` target and cost their own row
would have). These references do not suppress a selectable catalog-visible package's own row.
The source popup lists a row's references under **Includes** (the UI's word for `requires`), each
opening that package's source with **Back** to the row. `roborepo config status` prints them as an
`includes:` line under the row.
Each row also
carries `recommends[]`: its flattened recommendations (`recommendedClosure`: its own and those of
every package it requires, minus what it requires), less hidden or non-selectable ones, as references with the same fields plus their own `requires[]`. The row's
Dependencies popover lists both, each opening that package's source; `config status`
prints a `recommends:` line. Rows carry `selection` so the group switch counts only rows it can act
on.

Adding a feature of an existing resource shape is data, not code: declare its resources in the
owning `package.config.json`. A new shape needs a new `case` in the enable/disable switch
(`scripts/cli/packages.mjs`).

## Reading state

`readConfigSnapshot()` assembles a JSON snapshot from the live harness config, the
package catalog, skill resources, the permission manifest, and roborepo state files.
`GET /api/config` returns it; both the web view and the terminal flow render from it.

Package rows include `status`, `desired`, and `componentStatus` so the panel can distinguish
enabled, configured, disabled, partial, external, and blocked package state without treating every
observed component as an enabled package. `configured` is a fully-installed package whose only
not-`present` component is a runtime service the user has deliberately turned off (component state
`inactive`, e.g. telemetry capture disabled) — distinct from `partial`, which means an install is
genuinely incomplete.

Skill rows include a native-aware `inventory` object from `scripts/cli/skill-inventory.mjs`.
The skill source popup uses that same inventory, so it can show ownership, managed cache state,
native collision state, native-only metadata files, and per-harness install state before the skill
body and bundled context files.

## Writing state

Every mutation goes through one of the `{ ok, message }` primitives in
`scripts/cli/config-mutate.mjs` (or the package enable/disable path), so the web server
and terminal flow share one implementation:

- `mutatePackage(id, enabled)` → `enablePackage` / `disablePackage`. Beyond `{ ok, message }` it
  returns `outcomes[]` (one probed result per package the mutation applied or removed: `enabled`,
  `partial`, `blocked`, or `disabled`, with the probe's per-component detail), `recommendations[]`
  (recommended packages an enable left off, for the portal to offer), and `keptOnBy[]` (the selected
  packages that keep a deselected package on). A refused mutation (unknown id, dependency-only
  package, derived-only disable) is a `PackageMutationError` returned as
  `{ ok: false, message }`; nothing has changed when it is. The bulk endpoint returns the same
  `outcomes[]` per member and skips dependency-only members.
- `setSkillInstalled(id, enabled)` → materializes/removes the cache entry in `~/.roborepo/skills`
  and links/unlinks the skill in each installed harness's skill directory
- `setBehaviorBucket(behaviorId, bucket)` → writes a personal behavior override, then re-renders live global permissions
- `setCommandBucket(tokens, bucket)` → writes a personal arbitrary-command override, then re-renders live global permissions

Writes target the user's **live** config, not the repo template (`globals/`). The repo
template is changed only by the install/render pipeline.

Codex's live profile is the same in every repo: `roborepo config apply` and package-mode
`roborepo update` render no repository's paths into it. It grants only
`codexSandboxWritablePaths` (`scripts/harnesses/codex/index.mjs`): the manifest's
`temporaryLocations` for Codex under the home folder, today `~/.roborepo/scratch/**`, and the two
folders of delivery records, `~/.roborepo/delivery/ci/**` and `~/.roborepo/delivery/follow-up/**`,
from the list Claude's sandbox shares (`scripts/harnesses/delivery-records.mjs`).
Guarded plan and delivery commands reach a repo's Git data through Codex's approval hook instead
([Harness Provider Interface](harness-provider-interface.md#guarded-commands-under-a-harness-sandbox)).

The credential row also shows each harness's own note (`harnessFloors`, from a provider's
`safeguards.describe(rows).notes`): Codex matches key and `.env` files by exact name, and keeps a
`*.pem` wildcard only in `~/Downloads` and `~/Desktop`, so folders stay deletable on macOS.

## Web endpoints

The loopback-only portal server (`scripts/cli/portal-server.mjs`) serves `/agents`
and these write endpoints. Each returns the fresh snapshot so the client re-renders from
one response.

| Endpoint | Body | Result |
| --- | --- | --- |
| `POST /api/config/packages` | `{ id, enabled, cascade? }` | enable/disable a package. `cascade: true` also disables the selected packages that include it; without it, such a disable answers `409` with `error.code` `INCLUDED_IN_SELECTED` and `error.details.includedBy` (`[{ id, label }]`) |
| `POST /api/config/skills` | `{ id, enabled }` | link/unlink a skill |
| `POST /api/config/permissions` | `{ behaviorId, bucket }` or `{ tokens, bucket }` | set a named behavior or arbitrary command to `deny`, `ask`, `allow`, or `default` |

### Package source data

In the All repos scope the page loads `GET /api/packages` (`packageView()`, the same data
`roborepo package list --json` prints) and `GET /api/packages/sources` (`listSources()`) beside
`/api/config`, on every poll, after every package, source, or switch action, and when the window regains
focus. The config snapshot still drives categories and switches; `portal/config/app.js` matches
each Local and Remote item to its view row by `sourceId/id` and passes the row as
`item.packageState`, which `config-item.js` renders as the badge, pinned commit, state notes, and
Install / Update / Remove. On Local and Remote, `renderSourceTab` groups those items, plus view rows
with no snapshot item (a GitHub package not installed yet), into one card per source
(`templates.js` `sourceCard`), whose header carries the source's name and link, Remove, and (for
a source other than the workspace with two or more packages) a group switch, and whose rows are
the ordinary package rows (`item.inSource` drops the repeated source badge and commit). A GitHub source with one package is only that row,
with the repo link beside its name and Remove for the source. Items whose
source is gone go under Without a Source. `unresolved` and `shadowed` entries go in Needs Attention
on their source's tab, as do collisions, each with Install for one candidate. A GitHub package not
installed yet keeps its switch: `handleToggle` installs it (reading the preview and installing its
plan, without showing it) and enables it. A preview with `needsConfirmation` (a source outside the
trusted catalog) is shown first instead, through `confirmInstall`, with its warning; Cancel
installs nothing and flips the switch back. Adding a GitHub source with one package does the same.
The group switch (`onGroupToggle`) installs what is missing, through the Install All dialog when
that is two or more, then enables every package; when it installs exactly one, that one goes
through the same `needsConfirmation` check, and Cancel leaves the group switch off. Off disables
them all. `checkForUpdates` refreshes each enabled GitHub source when the page loads and then at
most hourly while it is open, and re-reads everything when one changed. If the view cannot be read the page lists packages untabbed, as before. If `/api/config` fails (a collision stops the catalog, and so the snapshot, from loading), the page shows the error and still renders the tabs and source cards from the view, so the clash can be resolved there. The routes
are described in [package-sources.md](package-sources.md#the-portal).

### Repo inspector endpoints

The scoped Agents view (`?repo=<urlKey>`) reads two GET routes in
`scripts/cli/portal-routes-config.mjs`. Both resolve the scope with `readRepositoryScope`: an
unavailable key answers `404 REPOSITORY_SCOPE_UNAVAILABLE`, and All repos answers `400`.

| Endpoint | Result |
| --- | --- |
| `GET /api/config/repository?repo=<urlKey>` | `{ status: "ok", checkout: { head }, providers, startup, entries, truncated }`, or `{ status: "checkout-unavailable", reason, message }` |
| `GET /api/config/repository/source?repo=<urlKey>&id=<harness>:<relPath>` | One entry's preview: `html` (rendered Markdown, the skill view, or the config key list), plus `content` for text bodies and `sections` for structured config |

`scripts/cli/repository-agent-config.mjs` owns the work:

- **Checkout selection.** `selectPrimaryCheckout` reads the record's `localRoots`. Exactly one
  `primary` root must have a recorded path; with none marked primary, the registered roots must
  resolve to a single Git family. The family's main checkout comes from Git's common directory
  (`mainCheckoutPath`), and its identity must still resolve to the requested `repositoryId`. Any
  other case (`no-path`, `missing`, `ambiguous`, `moved`) is checkout-unavailable; no other
  checkout substitutes. HEAD is read from the checkout's `HEAD` file; a reftable repo's placeholder
  there is resolved with `git symbolic-ref` and `git rev-parse` instead.
- **Discovery.** An asynchronous breadth-first walk bounded by `INVENTORY_LIMITS` (depth, entries
  visited, files returned, bytes per file and in total), so a large checkout never blocks the portal.
  Folders are listed one at a time in path order, so the limits cut at the same place every run. It
  skips `.git`, dependency trees, and build outputs (inside `.claude`, `.agents`, or `.codex` only
  `.git`, so a skill named `build` is still found), skips any subfolder with its own `.git`, and
  never traverses a symlink. Each relative path goes to every provider's
  `projectInventory.classify` (see `docs/internal/harness-provider-interface.md`), whatever the
  machine's enablement.
- **Reads.** File reads run up to eight at a time, with each file's share of the byte budget fixed
  in listing order before any read starts. `readConfinedFile` rechecks at read time that each parent
  is a real directory inside the checkout with no nested `.git`, that the file is regular and not a
  symlink, and that its realpath stays under the checkout. A symlinked entry is read through its
  target only when the target resolves inside the checkout to a path the walk could list (a
  symlinked skill folder resolves to its `SKILL.md`); the entry carries that `linkTarget`. A target
  shared by several entries is read once. Previews accept only an id the provider classifies again
  on the request.
- **Git.** Status comes from `git ls-files` (cached, untracked, ignored) and `git check-attr` through
  the hardened helper, never `git status`, which can run clean filters or an fsmonitor. Local
  modification is the in-process blob hash of the working file against the index entry. When a
  conversion attribute is set or unknown, the label is omitted whether or not the hash matches, since
  a clean filter decides what Git would store; a mismatch in a file with CR bytes is omitted too.
  `check-attr` also reads `linguist-generated`; a file carrying it is marked `generated`. In a
  partial clone `check-attr` does not run, so no attribute is known and nothing is marked.
- **Startup totals.** `startup` has one record per supported harness: the tokens a session started
  at the repo root reads from this repo, split into instructions, skill descriptions, and command
  descriptions, plus the instruction files counted. The provider's optional
  `projectInventory.startupEntries` picks the entries (Claude falls back to a root `AGENTS.md`
  without a `CLAUDE.md`; Codex lets `AGENTS.override.md` replace `AGENTS.md`, and counts root skills
  in both `.agents/skills` and `.codex/skills`, leaving out a `.codex/skills` skill whose name
  `.agents/skills` already has); generated files never count. A skill or command's description cost is `discoveryTokens`, measured as the global
  estimate measures package skills. The page adds the snapshot's `contextCost` startup tokens for
  Total Usage and colors only that total, with the startup thresholds.
- **Previews.** Text renders through `renderMarkdown`, then `withoutMarkdownImages` replaces each
  image with its alt text, so a repo file cannot make the page fetch a URL. A skill renders with
  `renderSkillSourceHtml`, the global skill popup's view, listing up to 40 bundled files and showing
  their text within one byte budget. JSON and TOML render with `renderConfigFileHtml`
  (`scripts/cli/config-tree-render.mjs`), whose key list shows booleans, numbers, and safe strings
  and hides values under `env`, headers, `command`, `args`, URLs, credential-named keys,
  credential-shaped text, and strings over `LONG_TEXT_LIMIT` (200 characters). The global page's
  `config-file` and `harness-hooks` popups use the same renderer, and their responses carry the
  rendered `html` only, never the raw file text.
- **Safety.** Providers' `describe` returns allowlisted section labels only, and the config
  renderer never puts a hidden value in its HTML. Nothing writes to the checkout, its Git
  directory, or machine config.

The page drops `generated` entries, groups the rest into rows (one per file path, one per skill
name), and files rows under Rules (Repo Root when any harness reads the file at root level,
otherwise Conditional), Config and hooks (by harness), and Skills. It discards an inventory or
preview response for a scope that is no longer current, and closes the preview dialog on a scope
change. `scripts/test/repository-agent-config-check.mjs` covers selection, discovery, confinement,
startup totals, preview rendering, and the no-process/no-write guarantees against real Git fixtures;
`scripts/test/config-tree-render-check.mjs` covers the TOML parser and the hidden values.

## Context Cost Estimates

The snapshot carries `contextCost` (computed by `scripts/cli/context-cost.mjs`): per-harness
token estimates for the configuration itself, rendered as a `Usage` row in the agent files
grid (one `<token-chip>` per harness, colored by level, with a contributing-amounts tooltip),
plus matching chips on the rules-file cells when rules are medium/high, per-package cost badges
for workspace packages, and chips in the source-inspect popup header.
`<token-chip>` is a shared web component (`portal/shared/token-chip.js`, styles in
`base.css`) so every cost chip renders and behaves identically.

Two cost classes are tracked and never mixed:

- **Startup** — text included automatically at chat start: the rendered rules payload
  (`CLAUDE.md` / `AGENTS.md` managed block) plus installed skill/command discovery metadata
  (frontmatter name and description). The authoritative startup rules number is measured from
  the full rendered output, not by summing source fragments; the remainder over package
  fragments is attributed to `core-baseline`.
- **On-demand** — text loaded only when invoked: full `SKILL.md` bodies and generated slash
  command wrappers. Deliberately never summed in the UI (skill bodies don't load together, so
  a machine-wide or section-wide sum is noise). Instead each package's single-invocation cost
  is rated on its own skill-size scale (`ON_DEMAND_LEVEL_THRESHOLDS`: low < 1k, medium 1k–3k,
  high > 3k) and only medium/high sizes render a colored per-item chip; low-cost skills show
  no chip.

Built-in packages get no per-item chip, and their popup chips render muted with no threshold
scale (`builtIn` on each package row in `behaviorView`): their size ships with the release, so a
warning is not something the user can act on. The per-harness startup totals stay the capacity
signal, and `scripts/cli/skill-structure.mjs` holds built-in skills to structure limits instead —
a `SKILL.md` body under 500 lines, a `## Contents` section in any reference over 100 lines, and
every reference linked from `SKILL.md`. `doctor` fails on a built-in skill that breaks them in a
development checkout, and warns about the user's own workspace skills.

Config/settings syntax, hook scripts, and MCP schemas never receive token numbers — they are
labeled `Not prompt context`, `conditional`, and `runtime-dependent` respectively. Disabled
packages keep a measured *potential* cost but contribute nothing to active totals.

All counts are estimates (`~4 characters per token`, `method: "estimated-v1"`). The
low/medium/high rating uses threshold families from
`manifests/platform/context-cost-thresholds.json`: full startup payloads and rendered rules use
the large startup scale; package rule snippets and skill discovery metadata use the smaller
Chat-Time Output/snippet scale; single skill/command invocations use the on-demand skill-size
scale. Results are cached by a stat signature over every input file plus enabled/install state,
so the 10-second portal poll does not re-read sources.

## Codex Worktree Permissions Coordinator

Codex permission profiles accept only concrete `workspace_roots`; they do not support a dynamic
"same repo name under my worktree parent" expression. Roborepo is therefore the coordinator that
materializes those roots.

The flow is:

1. `modules/repositories/worktree-folder.mjs` resolves the repo's worktree folder: the plans
   config's `<worktreeRoot>/<worktreeRepoName>`, else a confirmed cleanup folder, else
   `~/.worktrees/<repo name>`.
2. `roborepo config apply`, package-mode `roborepo update`, or a permissions toggle renders live
   permissions from the current working directory.
3. The generic permission renderer passes that folder, plus the plans config's extra
   `workspaceRoots`, to every provider's render as `workspaceRoots`, unless the provider overrides
   `permissions.trustWorktreeFolder`.
4. Codex overrides it with an empty list: its agent edits a worktree from a session opened in that
   worktree, and its approval hook approves the guarded commands that write Git data.
5. Claude overrides it with an empty list and trusts the folder at runtime through its
   `EnterWorktree` permission hook.

This keeps the provider seam intact: the platform owns the permission intent, the render
orchestrator passes context, and each provider decides whether its native permission model can use
that context. It also avoids granting all of `~/.worktrees`, which would let one repo's session
write into another repo's worktree family.

The repository boundary cannot be a path, because no rule syntax can express "wherever the session
happens to be".
So a scope change is an install-time concern, while a *boundary* change takes effect immediately.

Path-scoping changes must be worked through **per provider** — Claude and Codex both, not Claude
alone. The two render through different code paths in `scripts/harnesses/permissions-render.mjs`
and support different permission primitives; a scope that works in one is not evidence it works in
the other.


The home-relative credential denylist (`~/.ssh/**`) is correct on every machine, unlike a personal
*project* layout. Both forms contain `~`; only the second is a portability bug, which is why
`scripts/test/permission-rule-home-path-check.mjs` tests the bucket rather than the presence of a
tilde.

## Key Files

- `scripts/cli/config.mjs` — `readConfigSnapshot()`, `buildBehaviorView()`,
  `loadConfigSource()` (orchestrator).
- `scripts/cli/config-source-lookup.mjs` / `config-source-render.mjs` — source-popup file
  resolution and HTML rendering.
- `scripts/cli/root-config-view.mjs` — per-harness root-config drift view (shared by CLI and portal).
- `scripts/cli/config-live-rules.mjs` — live CLAUDE.md/AGENTS.md reading.
- `scripts/cli/config-cli-print.mjs` — terminal-only `roborepo config` output.
- `scripts/cli/skill-inventory.mjs` — shared read-only skill inventory for the CLI and portal.
- `scripts/cli/context-cost.mjs` — token-cost estimator, collectors, and stat-signature cache
  behind the snapshot's `contextCost`.
- `scripts/cli/package-probes.mjs` — read-only package live-state reconciliation.
- `scripts/cli/config-mutate.mjs` — the shared mutate primitives.
- `scripts/cli/packages.mjs` — `enablePackage` / `disablePackage` and package dependency
  resolution.
- `scripts/cli/permissions-render.mjs` — the permission render core.
- `scripts/cli/config-dashboard.mjs` — the `/agents` web view.
- `scripts/cli/portal-server.mjs` — the HTTP routes.
- `portal/config/` — the config page HTML, CSS, and browser JavaScript.
- `globals/packages/*/package.config.json` — built-in package configs.
- workspace `packages/*/package.config.json` — imported or locally authored package configs.

## Claude shell sandbox

Three behaviors carry sandbox intent in provider-neutral kinds that only the Claude provider
renders: `sandbox-shell` (kind `shell-sandbox`), and `reach-allowed-hosts` and
`reach-claude-log-upload` (kind `network-hosts`, each with a `hosts` list). `read-secrets` adds
`readableExceptions`, the public CA bundles its `*.pem` pattern would hide. All three set
`claudeOnly`, which the permission rows pass through like `codexOnly`; the portal, the terminal
printout, and onboarding label those rows "Claude only".

`claudeSandboxSettings` in `scripts/harnesses/claude/sandbox-settings.mjs` projects them into the
`sandbox` key, which `renderClaudeRootConfig` replaces whole on every render:

| Intent | `sandbox` key |
| --- | --- |
| `sandbox-shell` allow / ask / deny | `enabled: true` with `autoAllowBashIfSandboxed` true / false; `deny` renders `{ enabled: false }` only |
| `read-secrets` deny | `filesystem.allowRead` = `readableExceptions` |
| Each `network-hosts` behavior, allow / ask / deny | its `hosts` joined to `network.allowedDomains` / nothing / `network.deniedDomains` |
| Defaults | `reach-allowed-hosts` allow; `reach-claude-log-upload` deny, so a `claude` command run from a sandboxed shell does not prompt for the program's Datadog log address |
| Provider constants | `excludedCommands`, `filesystem.allowWrite: ["~/.npm"]` plus, while `write-scope` is `allow`, the home-folder `temporaryLocations` and the delivery record folders `~/.roborepo/delivery/ci` and `~/.roborepo/delivery/follow-up`, `network.allowLocalBinding: false` |

`excludedCommands` names individual `roborepo` subcommands rather than the whole CLI: the plans
store, delivery, the read-only GitHub identity check (`git github status`, and its alias `github status`), linked worktrees, the web
portal, `case-study save` and `case-study config`, telemetry commands that write capture state,
and the commands that write harness config. Commands that launch other programs (`agent-run`, `run`,
`browser`) stay sandboxed, so a wrapper cannot carry a test suite, scenario or script out of the
sandbox. `sandbox-settings.mjs` gives the
reason for each entry.

Writable temp folders and denied credentials are not repeated: Claude merges the `Edit` allow and
`Read`/`Edit` deny rules from the `permissions` key into the sandbox. `go-online` never affects
Claude. Codex skips both kinds. See [testing](testing.md#claude-sandbox-verification) for
the projection and enforcement checks.

Three command behaviors changed alongside the sandbox. They are ordinary `commands` behaviors, so
every provider renders them; `delete-files` and `switch-branches` depend on the Claude sandbox, while
`merge-pull-requests` does not, since `gh` runs outside it either way:

| Behavior | Change | Reason |
| --- | --- | --- |
| `delete-files` | Default `ask` → `allow` | Claude's shell sandbox confines deletes; `protected-branch-push.mjs` asks (Codex: denies) before deletes and discarded work in a checkout on a protected branch, and denies an unsandboxed `rm` in the session's own checkout, which runs unprompted inside the sandbox. |
| `merge-pull-requests` | New, default `deny` | Split from `change-github-directly` so it shows as its own row; agents never merge into the base branch. The protected-branch hook's `HOST_CLIS.github.denied` list also names `pr merge`, for the flag-first form |
| `push-code` | Default stays `ask`; `askDecidedByHook` | Claude renders no rule for its ask (`permissions-render.mjs`), because an ask rule outranks the protected-branch hook's allow of a verified push; the hook asks about the rest. Codex renders it as before. Under the GitHub agent identity, Claude keeps this default (no `git push` rule), while Codex renders its `agentIdentityBucket` (`allow`) |
| `apply-roborepo-update` | New, default `allow`; `allowGuardedByHook` | `roborepo update`, split from `mutate-harness-config` so agents can update after a merge. `protected-branch-push.mjs` asks (Codex: refuses) while the permission policy in the application folder differs from what the last update applied (`hook-snapshot.mjs` `POLICY_ENTRIES`) and is not exactly the recorded GitHub repo's default branch. It refuses, in every harness, a call that shares the command or holds a word it cannot read (`classifySharedCall`) |
| `run-local-portal` | New, default `allow`; `allowGuardedByHook` | `roborepo web`, which covers `web --detach` and `web stop`. A first run applies the permission policy, so the same hook checks `web` as it checks `update`, reading which commands the call launches; `web stop` and a command that only mentions `web` are not checked |
| `dev-helpers` | New, default `allow` | `roborepo dev git-fixture`, `roborepo dev sandbox-home run`, and `roborepo dev delivery-check-preview`, which only prints. The first two stay inside Claude's shell sandbox (`dev` is not in `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`), write only under the scratch store, and refuse a store inside a Git checkout; `sandbox-home run` accepts only `init` and `setup` |
| `run-delivery-check` | New, default `ask` | `roborepo dev delivery-check --deliver`, which starts agent sessions and opens real pull requests. It is not in `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`, so in Claude each run is approved to leave the sandbox |
| `run-post-merge-commands` | New, default `allow`; `allowGuardedByHook` | `roborepo delivery post-merge`, kept out of `guarded-delivery` because the commands it runs can include `roborepo update`. The same hook asks (Codex: refuses) under the same comparison, and refuses in every harness when the command shares a shell call with another one (`classifySharedCall`) |
| `switch-branches` | Default stays `ask` | `git checkout *` and `git switch *` are now in `excludedCommands`, because the desktop app runs sandboxed commands without consulting ask rules. `protected-branch-push.mjs` denies, not asks, a move of a checkout on a protected branch and creating and checking out a branch in the primary checkout; its deny outranks this ask. It also denies a file checkout written with `--` or `--ours`/`--theirs`, naming the matching `git restore`, which this ask does not cover |
| `check-harness-config` | New, default `allow` | The read-only `skill`, `config`, `workspace`, `package dev`, and `dev` checks, split from `mutate-harness-config`, which now lists those namespaces' writing verbs instead of the namespaces. An ask rule outranks an allow rule, so an allow beside the old `Bash(roborepo skill:*)` ask would have changed nothing. Check forms are allowed as `<command> --check`; the same command without it (`skill audit`, `skill render-commands`, `skill triggers`, `config rules`) is in neither behavior and prompts by default. `agent-permission-defaults-check.mjs` lists each check as reviewed read-only |

`roborepo git trust` and `git untrust` sit in `mutate-harness-config` (ask) and in
`ROBOREPO_UNSANDBOXED_SUBCOMMANDS`: they write the trust file in each harness home, which the
sandbox refuses so that an agent cannot trust a repository by itself. The read-only
`roborepo git trusted` is listed by name in `inspect-install` (allow).

The `roborepo case-study` commands split the same way. `case-study config` sets the folder `case-study save`
may write, so it sits in `mutate-harness-config` (ask). `case-study save` has its own guarded behavior,
`save-case-study` (allow): it takes no target path, reads only Markdown from the scratch store, refuses
a moved state root, and never overwrites. Both run outside Claude's sandbox. `case-study where` only
reads, so it stays sandboxed and is listed in `inspect-install`. Codex keeps an allowed command inside
its sandbox and is granted no destination folder, so there `save` prints the command for the user's
terminal.

`plan-store-commands` (which includes `plans validate` and `plans repair`) and `plan-lifecycle`
(`roborepo plans sync-base` and `stop-servers`) together pre-approve every plans subcommand a plan
workflow runs. They are two of the five guarded allow behaviors whose commands run outside the shell
sandbox; `guarded-delivery`, `check-github-identity`, and `save-case-study` are the others.
`agent-permission-defaults-check.mjs` fails when any other allowed `roborepo` command overlaps the
sandbox exclusion list (`ROBOREPO_UNSANDBOXED_SUBCOMMANDS`) without being a read-only command it
lists by name, so a new unsandboxed command prompts until someone reviews it. A plans command that is piped or redirected stays sandboxed, cannot
lock the plans store, and prompts when retried outside the sandbox.

## Codex credential profiles

The resolved `read-secrets` behavior supplies the 15 native deny patterns. Codex preserves `~/`
anchors for runtime home resolution and translates Claude's absolute `//` anchor to `/`.
Build and live rendering share this projection; neither embeds the builder's or a synthetic
`/Users/you` home. A native probe with a temporary home verified portable home resolution, so
live apply needs no separate target-home materialization option.

Writable mode retains `managed-workspace`, its workspace roots, approval policy and network
setting. With credential denial, read-only mode selects `managed-read-only`, extends `:read-only`,
and adds filesystem denies without writable roots. Without credential denial it retains the
built-in read-only profile. Reapply removes old owned profile tables, including previous denies,
while preserving foreign root keys such as `notify` and unrelated tables.

The rendered block describes unsupported prompting and unverified surfaces. It does not detect
an older binary or override inherited policy. Native verification is explicit and exits unavailable
when the runtime/platform cannot be tested. On Linux, Codex refuses root-anchored globs and starts
no session, so the render scopes each one to `~` and `/tmp`; Windows still renders them unbounded.
There is no verified enforcement claim for either platform. See
[testing](testing.md#codex-credential-verification) before relying on a rendered boundary.
