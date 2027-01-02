---
name: roborepo-development
description: >
  Repo-local guidance for developing RoboRepo itself: installer and update flows, package/apply
  state, provider adapters, generated outputs, CLI, portal, and tests. Use for implementation or
  architecture work inside this repository. For shared/exportable agent skills and rules, use
  roborepo-support. This skill stays in the development checkout; never install or export it to
  client repositories.
---

# Roborepo Development (internal)

Mechanic's manual for developing roborepo itself. Distinct from `roborepo-support`
(operating shared/exportable skill, rule, hook, MCP, and parity content). This skill is
firewalled to this repo — it loads only when an agent works inside this repo.

Use the docs below to find the relevant implementation, then verify current behavior in code.
When a doc disagrees with code, correct the guidance as part of the change.

## Package development

When creating, changing, installing, removing, or reviewing a RoboRepo package (anything under
`globals/packages/<id>/`, or the `roborepo package *` CLI family), load
`references/package-development.md` before editing. Don't restate it here — it owns manifest
schema, resource-type validation depth, apply/reconcile behavior, and the completion checklist.

## Which doc answers which question

| Question | Doc |
|----------|-----|
| Symlink map, sync flow | `docs/user/reference/architecture.md` |
| Shared vs. internal skill layers | `docs/internal/skills-and-commands.md` |
| The current `roborepo` CLI surface | `docs/user/reference/roborepo-cli.md`, `manifests/platform/cli/command-definitions/**` |
| Detailed CLI internals | `docs/internal/cli-internals.md` |
| Conflict / collision behavior on install | `docs/user/reference/config-collision-handling.md` |
| Rules generation + layering | `docs/internal/rules-parity-and-layering.md` |
| Provider registry, capability adapters, and new harnesses | `docs/internal/harness-provider-interface.md`, `scripts/harnesses/registry.mjs` |
| Git host (forge) providers and adding a second one | `references/forge-providers.md`, `modules/forge/registry.mjs` |
| Skill/command mechanisms and trigger fixtures | `docs/internal/skills-and-commands.md`, `docs/user/reference/roborepo-skills.md` |
| Where every doc lives | `docs/internal/docs-map.md` |
| Hook behavior (Claude / Codex) | `docs/user/reference/{claude,codex}-hooks.md`, `docs/internal/hooks-internals.md` |
| Test layout and which suite covers what | `docs/internal/testing.md`, `docs/internal/test-scenarios.md` |
| Runtime service internals | `docs/internal/developer-runtime-internals.md` |
| Agents/config panel and Plans portal | `docs/internal/config-panel-internals.md`, `docs/internal/plans-portal-internals.md` |
| Portal pages, shared browser code, API routes, and checks | `docs/internal/portal-architecture.md`, `scripts/cli/portal-server.mjs`, `scripts/test/portal-ui/` |
| NPM release workflow and maintainer doc placement | `docs/internal/npm-release.md` |
| Install UX + daily commands | `docs/user/guides/setup-and-daily-use.md`, `docs/user/guides/install-workflows.md` |
| Skills, two layers, client utilities (user-facing) | `README.md` |

## Repo dir convention (the one thing to internalize first)

- `globals/system/` holds required shared behavior; `globals/packages/<package>/` holds selectable
  features; `globals/harnesses/<id>/` holds provider-specific source. `generated/<id>/` is rendered
  install output. The provider registry determines which harnesses receive it.
- `.claude/` and `.codex/` in this checkout are PROJECT-SCOPE config, not the user's
  global harness homes.
- `globals/packages/<package>/skills/<name>/` is the canonical package-owned shared layer;
  `globals/system/skills/<name>/` holds required system skills. Enabled shared skills are
  materialized into `~/.roborepo/skills/<name>`, then linked into each supporting harness's
  native global skill directory.
- `local/skills/<name>/` is the repo-only layer. `scripts/build/link-skills.sh` links it into the
  project-scope skill directory of every registered provider that supports skills (currently
  Claude and Codex). It is not a source for global installation or client export.
- Mutable global config files should not be direct symlinks to repo source; use a generated or
  exported active file so runtime trust, hook approval, and machine-local state stay outside the
  shared baseline.

Everything else (the two symlink levels, the layer table) lives in
`docs/user/reference/architecture.md`. Read it there.

## Operational judgment (not in the docs)

- **Build checkable steps as code.** Before writing skill or rule text that tells a model to perform
  a step, ask whether the step has a defined procedure or a checkable answer: a state to read, a
  value to compute, a prompt to assemble. If it does, build it as a `roborepo` command, a hook, or a
  test, and have the instructions run it and copy its output (`roborepo plans report` is the
  pattern). Leave to the model only the judgment and orchestration no code can do. This is goal 6
  in `docs/internal/project-goals.md`.

- **Cross-harness behavior is parity in outcome, not parity in execution.** Put shared guarantees
  in the capability contract and provider adapters (`scripts/harnesses/contract.mjs`), rather than
  porting one provider's native mechanism to another. Check the registered providers before changing
  cross-harness behavior; Claude and Codex can implement the same capability differently.
  `validateCapabilityAdapters` checks that each declared capability has its required methods, but
  it cannot prove their behavior. Add behavior checks for the providers affected by the change.
- **Harness-specific code lives in providers; platform code never names a harness.** Common
  behavior goes in the capability contract and adapters; anything one harness does its own way
  (config paths, file formats, env keys, display names) goes in that provider under
  `globals/harnesses/<id>/` and `scripts/harnesses/`. Platform code, portal copy, and findings get
  the harnesses from the registry's list of enabled providers, which changes with the user's setup,
  never from a static list or a hard-coded `"claude"` / `"Codex"` branch. Text a person reads
  says "your harness settings" unless it names harnesses from that list. Before adding a harness
  check outside a provider, ask which provider method should answer it; if none does, add one.
- **Git-host-specific code lives in forge providers, the same way.** Anything GitHub does its own
  way (`gh`, tokens, rulesets, pull request calls) goes in `modules/forge/providers/github/`; other
  code asks `modules/forge/registry.mjs` for the repo's provider and its capability. Each provider's
  agent account acts only on that provider's hosts. Read `references/forge-providers.md` before
  touching that layer or adding a provider.
- **Adding any skill:** prefer `roborepo package dev create` / `package dev add-skill`. Shared skill →
  a package under `globals/packages/`, then run `roborepo skill sync-global` to refresh the machine-local cache and
  harness views. Shared command surfaces are rendered from package `slash-command` resources; run
  `roborepo skill render-commands --check` and `roborepo skill triggers --check` when descriptions
  or command exposure change. Internal/
  repo-only skill → `local/skills/`, then run `scripts/build/link-skills.sh` for this repo's
  project-scope links. Never hand-write `ln`.
- **The firewall is code, not convention.** `link-skills.sh` manages repo-local links;
  installation and export read package/system shared skill sources. There is no code path from
  `local/skills/` to global config or a client export. Don't add one.
- **Reuse the link/conflict primitives.** Bash: `scripts/install/install-lib.sh` (`link_item`,
  `link_item_clean`, collision prompts) and `scripts/build/skill-lib.sh` (`list_source_skills`). Node:
  `scripts/cli/skill-lib.mjs` (`listSourceSkills`, `ensureSymlink`, `linkLocalSkills`, `writeZip`).
  Don't re-derive the "what is a skill" rule or hand-roll `ln`/`symlink` logic.
- **Generated outputs are not editable.** Baseline rules under `generated/<provider>/` come from
  `globals/system/rules/shared/`, `globals/system/rules/capabilities/<capability>/` (for each harness
  that declares the capability), and provider-specific fragments via
  `scripts/build/render-rules.sh`; `scripts/cli/rules-render.mjs` adds enabled package fragments
  when rendering live home rules. Agent permission outputs are rendered from
  `manifests/inventory/agent-permissions.json` by `scripts/build/render-agent-permissions.mjs`.
  Edit sources, re-render, then check. `doctor.sh` flags drift.
- **Installed hooks read a snapshot, not this checkout.** Edits to
  `manifests/inventory/agent-permissions.json` and to a module a hook imports (`modules/retention/`, and `modules/repositories/`,
  `modules/plan-suite/` and `modules/forge/` for the EnterWorktree trust hook and OpenCode's write check)
  reach the installed hooks only after `roborepo update`, which refreshes `~/.roborepo/hook-snapshot/`
  (`scripts/cli/hook-snapshot.mjs`). Agents run `roborepo update` and `roborepo delivery post-merge` without a prompt unless those
  files, or the permission hooks' source (`POLICY_ENTRIES`), differ from what the last update
  applied: then the push guard asks (Codex: refuses), so expect one prompt after editing them. Hooks never read `REPO_ROOT`, `app-root.json`, or their own
  location, so an agent's edit here cannot change what they allow. A check that runs a hook seeds a
  snapshot with `scripts/test/lib/hook-snapshot.mjs` and passes its state root. When a hook starts
  importing another module folder, add it to `HOOK_SNAPSHOT_ENTRIES`. The snapshot does not cover
  the CLI: in this checkout `roborepo` runs your working tree, hooks and allowed commands included,
  so an agent edit under `scripts/cli` or `modules/` runs unsandboxed at the next one. That is an
  accepted limit of development installs (`docs/internal/root-domains.md`).
- **RoboRepo's own Git transfers need a hosted remote.** The Git runner
  (`modules/repositories/git-exec.mjs`) refuses fetch, pull, push and `ls-remote` to a local path
  or `file:` URL, because the receiving repository's hooks would run. A check whose fixture uses a
  local bare origin sets `ROBOREPO_ALLOW_LOCAL_GIT_REMOTES=1` (`scripts/test/lib/plan-git-fixture.mjs`
  does).
- **`generated/` files are install baselines, not just fixtures.** `generated/<provider>/` is both the
  tracked artifact tests diff against AND `rootConfigBaseline` (`scripts/cli/paths.mjs`), which
  install/apply merges into each provider's live home (`scripts/cli/presets.mjs`).
  Claude's merge UNIONS permission arrays, so anything in the tracked file is additively copied into
  every real home and cannot be removed by a later render. Never change a `generated/` file to make a
  test deterministic: a placeholder that reads as obviously fake in the repo (`/Users/you`) ships
  verbatim to users. Fix the test instead — point it at a temp render, or pass explicit render
  options — and keep the tracked artifact equal to what a real install should produce.
- **Adding global commands:** there is now ONE global command (`roborepo`); prefer adding a
  `roborepo` subcommand over a new `bin/` entry. If you ever DO add a `bin/` command, wire it in
  three places — `install-global-commands.sh` (preflight + `link_command`), `doctor.sh` (file +
  link check), `verify-install.sh` (link check) — or it's half-installed.
- **Script conventions:** idempotent; `--dry-run`; verifiers take `--check`. Collisions warn,
  preserve the local copy, print an agent merge prompt — never clobber.
- **Pre-launch compatibility:** until roborepo has launched and real users depend on public
  behavior, do not add backwards-compatibility shims, deprecated aliases, or old command paths
  when changing features. Prefer one clear current interface. Start supporting deprecated
  commands/features only after launch, when compatibility is an explicit product requirement.
- **`--quiet`/`-q` on the checkers.** `doctor.sh`, `verify-install.sh`, `test-cli.sh`, and
  `link-skills.sh` all accept `--quiet`: suppress the per-check `ok:`/`+ linked` lines, still
  print every failure plus a one-line `… (N checks)` / `N passed, M failed` summary, exit code
  unchanged. Use the bare script + `--quiet` for a readable, permissionable check — never pipe a
  verifier through `grep`/`head` to trim output. `doctor.sh` also folds `link-skills.sh --check`,
  so it is the single repo-health entrypoint (`--installed` adds live global harness
  link checks including per-skill skill links); `test-cli.sh` stays the separate test suite.
- **Health gate before handoff.** After a merge from main, generated-file change,
  provider/adapter change, CI/workflow change, or `scripts/test/` addition/removal, run
  `bash scripts/doctor.sh --quiet` and `git diff --check` before final/push. `doctor.sh` is the
  provider-registry health gate; do not substitute narrower render/catalog checks when the change
  touches harness, provider, test, or CI plumbing.
- **Prose-only edits** to a skill, rules file, package description, or doc: run
  `npm run check:prose` as the baseline. It runs the `prose` group in
  `scripts/test/check-groups.json`, the rendered-rules check, and the skill audit in check mode;
  it passes in Claude's and Codex's sandboxes, changes no file, and has an allow rule in every harness. Beside
  it, run the checks that read the edited file (`git grep -l <path> -- scripts/test`),
  `roborepo skill triggers --check` when a skill description changed, and
  `docs-reference-check.mjs` for docs. No `doctor.sh`, no `npm run check`. A new check file that
  reads skill or rule text and passes in the sandbox joins the `prose` group. Skill shape limits
  (500-line `SKILL.md` body, `## Contents` in references over 100 lines, every reference linked)
  are enforced by `scripts/cli/skill-structure.mjs`.
- **Full CI parity is expensive.** `npm run check` is the full local CI parity gate: main suite,
  install-collisions, package install, and Docker clean-machine checks when Docker is available.
  Do not use it as the default cleanup loop for ordinary review or CodeRabbit feedback. Prefer
  targeted checks plus `bash scripts/doctor.sh --quiet`; run `npm run check` locally only for
  changes to CI/workflow/test orchestration itself, or a release. Pushes rely on the pre-push check
  (`scripts/test/pre-push-check.sh`: doctor, docs references, `git diff --check`) and on CI, which
  runs the full gate on both legs; read the CI result instead of reproducing it.
- **Docker test sandboxes:** use them for machine-shape behavior: clean `HOME`, clean `PATH`,
  package-mode install/uninstall, fake harness discovery, and generated config projection. Use one
  disposable image, one fresh container per scenario, one package install per scenario, and many
  assertions inside it. Repeating npm install/uninstall per assertion is not scalable; reserve that
  for lifecycle tests whose subject is install/uninstall itself. The doc of record is
  `docs/internal/docker-test-sandboxes.md`.
- **Cross-platform floor:** Node cores use only `node:` built-ins (no shelling to
  `zip`/`unzip`/`ln`), so the same code runs on macOS/Linux/Windows. Keep it that way.
- **Skill discovery paths come from provider manifests.** Currently the project-scope directories
  are `.claude/skills` and `.codex/skills`; global paths use the corresponding
  home directories. `link_global_skills` in `scripts/install/install-lib.sh` links each enabled
  shared skill into supporting harnesses. Do not add a hardcoded two-provider list to platform code.
- **`internal` is VISIBILITY, not availability.** Two different axes get conflated constantly:

  | Axis | Mechanism | Means |
  |------|-----------|-------|
  | Visibility | `kind: "internal"` on a command definition | Hidden from menus and scoped help; **still runs fine on end-user machines** |
  | Visibility | `advanced: true` | Kept out of the root menu; still listed under its own namespace's help |
  | Availability | `developmentOnly: true` on a command definition | Not listed, not resolvable, and not helpable off a dev checkout — `roborepo <it>` reports "unknown command" |
  | Availability | Script under `local/` + `requiresDevelopmentCheckout` | Runtime gate for a command that IS reachable but cannot work; prints why and exits 1 |

  The two availability rows are complementary, not alternatives. `developmentOnly` is enforced in
  `command-catalog.mjs` (listing, via `childEntries`) AND `command-resolver.mjs` (resolution, via
  `matchPath` — which walks raw children and would otherwise still open the menu for a command
  every listing hides). `requiresDevelopmentCheckout` is the last line of defence inside the
  command itself. A `developmentOnly` namespace still gets validated on every machine, because
  `validateCommandCatalog` passes `includeUnavailable: true` — a malformed definition that ships in
  the tarball must not fail only on a maintainer's laptop.

  `internal` does NOT mean "not for users" — `setup`, `bundle`, `onboard-intro`, and `presets` are
  all `internal` *because* they are machine-invoked install-time commands that must run on every
  end-user machine. It means "not something a human browses to."

  For dev-checkout-only behavior use `local/` plus the gate. `package.json`'s `files` never
  publishes `local/`, but it DOES publish `manifests/` — so the command definition reaches an npm
  user even when the script it points at does not. Without `requireDevelopmentCheckout()`
  (`cli/roots.mjs`) that surfaces as a bare `missing script:` path error instead of an explanation.
  Belt and suspenders: the script is absent AND the gate fires.
- **The `dev` namespace** (`manifests/platform/cli/command-definitions/dev/`, `cli/dev.mjs`) holds
  development-checkout-only tooling. `dev start`/`dev stop`/`dev status` orchestrate by calling the
  same commands a human would (the fixture script, `web`/`web stop`) so there is one authoritative
  code path per service — do not give the orchestrator its own copy of that logic, and do not add
  thin per-service wrappers that only re-expose what a root command already does. The namespace
  carries `advanced: true` to stay out of the root menu; its children deliberately do not, because
  `includeAdvanced: false` in `help-renderer.mjs` would hide them from `roborepo help dev` too.
- **Dev fixtures are hidden from every registry reader unless dev mode is on.** `dev start` writes the
  `<stateRoot>/repositories/dev-fixtures-enabled` marker and `dev stop` removes it. `loadRegistry`
  (`modules/repositories/registry.mjs`) drops fixture records (`isFixtureRepository`: a
  `github.com/example/*-fixture` id) without the marker; `updateRegistry` reads the unfiltered file,
  so saving never erases them. It is a marker, not a process flag, because `dev start` adopts a
  portal that is already running. A reader that must see fixtures regardless needs its own read.
  Runtime's web snapshot (`buildSnapshot` in `scripts/cli/developer-runtime.mjs`) follows the same
  marker: outside dev mode it also drops running fixture listeners, which never pass through the
  registry filter.
- **`web --detach` cold starts are slow.** A cold start has measured ~29s on a normal dev
  checkout. `waitForPortalReady` allows 60s for that; do not "tidy" it back down to a
  few seconds or every cold detached start fails while the child goes on to bind moments later.
- **Resolve before killing when starting a portal.** Both `serveCommand`'s foreground path and
  `startDetachedPortal` call `resolvePortalPort` FIRST and only `killExistingServer` after the reuse
  branch has declined. The detached path used to kill first, which made its reuse branch dead code:
  every `web --detach` SIGTERMed a healthy portal and respawned it. `resolvePortalPort` already
  covers what the early kill was for — it restarts a STALE portal (one running code that changed
  since it started) and waits for the port to free. Keep the two paths in the same order.
- **A change under `portal/` or to `scripts/cli/portal-server.mjs` is a served change.** A plan
  whose diff touches either starts the portal for the user and leaves it running, however small
  the edit; "mostly a CLI change" is not a reason to skip it.
- **Start a worktree's portal from inside that worktree.** Runtime files a listener under the
  checkout that holds the process's working directory (`resolveIdentity(cwd, ...)` in
  `modules/developer-runtime/discovery.mjs`), so `node <worktree>/scripts/cli/main.mjs web` run
  from the primary checkout shows on the main branch's row. Use
  `cd <worktree> && node scripts/cli/main.mjs web --detach --no-open --port <port>`. Leave
  `ROBOREPO_STATE_ROOT` unset unless the check
  needs isolated state: a portal under another state root is dropped from the main portal's scan
  on purpose (`withoutForeignStateRoots`), so it never appears on the Repos page.
- **Hand the portal to the user as a URL; do not open it in a harness's built-in browser pane.**
  The owner reviews the portal in their own browser. Start it detached from the shell with the
  command above and report `http://localhost:<port>`. This overrides a harness instruction to
  start dev servers through its preview tool: never add an entry to `.claude/launch.json`. Each
  entry hard-codes one worktree's path and port, nothing removes it, and the file fills with
  entries for worktrees that no longer exist. Capture your own evidence with `roborepo browser`.

## Letting agents run an action without approval

When an automated step keeps stopping for approval, do not allow the raw command. Follow this
pattern. Worked examples: `roborepo delivery worktree` and `update-main`; `delivery pr-open`, which
checks the pushed head instead of pushing, so every push stays a plain `git push` the push guard
reads; `delivery review-threads reply` and `resolve`, which replace looped `gh api` calls the hook
cannot read; `delivery move-edits`, which drops its stash entry only after a clean apply; and
`dev git-fixture` and `dev sandbox-home run`, which stay inside the sandbox and write only under
scratch.

1. Wrap the action in a `roborepo` command that checks its inputs and refuses unsafe states. An
   allow rule matches text; it cannot check where a command writes or what state it starts from.
2. Define the command under `manifests/platform/cli/command-definitions/`.
3. Add it to a `commands` behavior in `manifests/inventory/agent-permissions.json`, usually an
   existing `allow` one such as `guarded-delivery`. That one entry renders Claude's allow rule,
   Codex's command approval, and the Config panel row. Re-render with
   `node scripts/build/render-agent-permissions.mjs`.
4. Check each harness's sandbox separately, in that harness's provider:
   - **Claude:** if the command cannot run inside Claude's sandbox, add its subcommand to
     `ROBOREPO_UNSANDBOXED_SUBCOMMANDS` in `scripts/harnesses/claude/sandbox-settings.mjs` with the
     reason, unless a prefix (such as `delivery`) already covers it. Never exclude a command that
     launches other programs.
   - **Codex:** its sandbox keeps `.git` read-only and grants no per-repo paths. A command that
     writes Git data runs on an escalation request, which the approval hook approves for the repo
     the session is in when its behavior is in `CODEX_HOOK_APPROVED_BEHAVIORS`
     (`scripts/harnesses/codex/hook-approved-commands.mjs`, kept equal to the hook's own copy). Such
     a behavior renders no Codex allow rule, because Codex ignores escalation for an allowed
     command. Call `sandboxPreflight` (`scripts/cli/sandbox-preflight.mjs`) before the command's
     first write, so a blocked run says what to do.
5. Run `roborepo update`, then run the command from a fresh session in default mode and confirm it
   shows no prompt.

When the action is a read-only verb inside a namespace that an `ask` behavior covers, an allow entry
beside it changes nothing: Claude's ask rule outranks its allow rule. Split the namespace instead, as
`check-harness-config` does for `mutate-harness-config`: list the namespace's writing verbs in the ask
behavior, the read-only ones (check forms as `<command> --check`) in an allow behavior, and add each
read-only one to `REVIEWED_READ_ONLY` in `agent-permission-defaults-check.mjs`. A writing form that
shares a check's prefix stays in neither and prompts by default.

When the read-only half of a command is a mode of the writing one (a preview flag), give it its own
verb instead: `git worktrees discard-preview` prints the receipt and the exact `discard` command,
and `discard` keeps only its apply form and its ask. Both harnesses match a rule by whole words, so
the ask on `discard` does not reach `discard-preview`; the defaults check proves it.

## The `roborepo` CLI (the single consumer front door)

`roborepo` is the ONE command a consumer runs. `scripts/cli/main.mjs` is a thin composition root:
load catalog, resolve command, run adapter. User-facing command metadata lives in schema v2 catalog
files under `manifests/platform/cli/command-definitions/**`. Prefer fixing catalog definitions or docs over command
execution code unless behavior is actually wrong. Subcommand impls live under `scripts/cli/`;
`paths.mjs` defines app/workspace/state roots and package mode, while `skill-lib.mjs` holds shared
Node primitives (zip, prompts, symlink helpers). Bash shim is `bin/roborepo`. No-arg = interactive
menu (arrow keys + numbered fallback via `selectMenu` in `cli/skill-lib.mjs`).
Subcommands, grouped by category:

- `skill adopt` / `skill export-to-project` / `skill link-project` / `skill inspect` /
  `skill audit` / `skill triggers` / `skill render-commands` / `skill native` — shared skill,
  slash-command, ownership, and invocation-policy tools. They operate on the shared/client-local
  layer — never `local/skills/`.
- `run <cmd>` / `agent-run <cmd>` (`cli/run.mjs`) — the trimmed-output runner, and the same runner
  behind an argv allowlist so it can be safely permission-listed.
- `mcp add <name-or-url>` / `mcp apply` (`cli/mcp.mjs`) — register/apply MCP server config with
  every MCP-capable harness. Presets live in `manifests/inventory/mcp-presets.json`; portable
  intent lives in `manifests/inventory/mcp-servers.json` (both empty in the shipped catalog; tests
  add fixture presets through `makeAppRoot({ fixturePackages: true })`).
- `package enable <package-id>` / `package disable <package-id>` / `package manage` / `presets` — package and preset
  feature toggles. Package mode separates immutable app files, portable workspace resources, and
  machine-local state; do not collapse those roots.
- `package list|inspect|status|validate|enable|disable|reconcile|adopt-live` and
  `package dev create|add-skill|validate` (`cli/packages.mjs`) — full package lifecycle surface.
  Authoring lives under `package dev`; the rest operate on the catalog and live state. See
  `references/package-development.md` for details on each subcommand.
  `enable`/`disable` already apply live immediately — no `roborepo update` needed afterward.
- `init` / `setup` / `workspace` / `version` — first-use setup, package-mode setup, and
  root inspection tools. `library` opens the package browser.
- `harness list|inspect|detected|enable|disable|refresh|withdraw` — harness provider discovery and
  management. `disable` only stops RoboRepo managing a harness; `withdraw` actively unmerges what
  RoboRepo already wrote into its live config.
- `git inventory|remote-sync-check` and `git worktrees cleanup|discard|legacy-recovery|archives|restore|hook
  install|hook uninstall` — repo inventory plus guarded worktree retirement. Recovery copies remain
  only in legacy recovery refs; new removals are permanent and require preservation proof or a receipt.
- `plans ...` (`kind: "internal"`, `cli/plans-command.mjs`) — the lifecycle backend the plan-suite
  skills and the Plans portal call (`start`, `submit`, `approval`, `close`, `archive`, ...).
- `browser probe|run` — Playwright-backed evidence capture for local apps; needs the
  feature-verification package.
- `config status|apply|permissions|root inspect|rules check-home` — live harness config inspection
  and application. `config rules --check` and `config permissions --render|--check` render or
  verify the tracked generated baselines (development checkout).
- `web` / `web stop` / `telemetry ...` / `runtime` — local portal, telemetry capture/reporting, and
  the Runtime service.
- `dev start|stop|status`, `dev fixture start|stop|status` (`cli/dev.mjs`), `dev git-fixture` and
  `dev sandbox-home run` (`cli/dev-scratch.mjs`), `dev delivery-check` (`cli/dev-delivery-check.mjs`:
  one real delivery per harness, compared; run it after changing delivery rules, hooks, or
  permissions, and let its approval reach the user), `dev delivery-check-preview` (what that would run,
  with no approval) — development-checkout-only tooling, gated by
  `requireDevelopmentCheckout()`. See the `dev` namespace note above before adding to it.
- `update`/`uninstall`/`doctor` — lifecycle verbs that dispatch to the existing scripts. `update`
  re-runs `scripts/install/main.sh`; in package mode it aliases to `config apply`.
- `maintenance doctor|repair|repair local-config|repair skill-links|stores|portal-pids|uninstall|version`
  — diagnosis and recovery. Repair lives here, not at the root.

Client skill behavior details:
- `skill export-to-project` / `skill link-project` / `skill native` — the
  dual-harness skill tools (export bundles + copies into `.claude/skills` + `.codex/skills`;
  project linking is `.codex/skills` → `.claude/skills`, with prune; native prints the harness
  plugin/skill escape hatch). Read only the shared /
  client-local layer — never `local/skills/`.

Adding a new `roborepo` subcommand: add or extend the command definition under
`manifests/platform/cli/command-definitions/**`, point it at the existing execution adapter where
possible, and only write module code under `scripts/cli/` when the behavior is new. A removed
command is simply deleted: there is no retired-command routing (see Pre-launch compatibility).
Run `node scripts/test/cli-command-catalog-check.mjs` after catalog edits and
`node scripts/test/cli-surface-integration-check.mjs` after resolver, adapter, help, or menu
behavior changes. Only ONE global command exists (`roborepo`), so the old
per-command 3-place wiring is gone — `install-global-commands.sh`, `doctor.sh`,
`verify-install.sh` each reference only `roborepo`. MAINTAINER scripts (`render-rules.sh`,
`link-skills.sh`, `test-*.sh`) stay OUT of `roborepo`.

**Tests:** `scripts/test/cli-command-catalog-check.mjs` validates schema v2 command catalog
definitions. `scripts/test/cli-surface-integration-check.mjs` exercises help, namespace fallbacks,
concise/verbose doctor output, and detached portal routing. Tests that need a built-in MCP,
tool-approval, or hook-script package use the test-only fixture packages
(`scripts/test/fixtures/packages/`) through `makeAppRoot({ fixturePackages: true })` or, in shell
suites, `scripts/test/make-fixture-app-root.mjs`; no shipped package carries those resource types. `scripts/test/test-cli.sh` smoke-tests the subcommands (skill link-project/prune/
uninstall/conflict, export-to-project/override/firewall/self-pollution guard, sync-global, inspect,
native, trigger checks, run, `mcp add/apply`, lifecycle dispatch, menu fallback, package/workspace
paths) against throwaway temp repos. Run it after behavior changes under `scripts/cli/`. `doctor.sh`
also asserts `skill-lib.sh` and `cli/skill-lib.mjs` agree on the skill list (parity guard). Use
`scripts/test/test-install-collisions.sh --quiet` after installer, root-config, link, or
collision-flow edits.
