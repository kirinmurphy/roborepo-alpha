---
id: user-managed-packages-and-add-workflows
next_action: Approve commit a7796efa in /plan-review, then merge PR 146 and run /plan-close.
blocked_by: []
depends_on: ["bysyzl1e"]
related: ["jdsobwn", "62hoz5a9", "o9zwxuav", "4qzo8h0s", "74h2tlim", "package-cli-test-guide"]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
worktree: packages-add-skill-command
---

# Package Management: Part 05 - Add a Skill You Already Have With One Command

## Summary

RoboRepo already installs, updates, and removes packages, and the Agents page already splits them
into System, Local, and Remote tabs. A user's own content lives in **the workspace**: one folder on
their computer whose packages appear on the Local tab. Today a skill reaches the workspace in two
ways: `/skill-write` writes a new one with an agent, and `roborepo package dev create` scaffolds an
empty package for a developer to fill in.

What is missing is the short path for a skill the user already has. A user holding a `SKILL.md`
folder has to learn the package format and hand-write a `package.config.json` before RoboRepo will
manage it. This plan adds `roborepo add skill <folder|github-url>`, which turns that folder into a
workspace package, turns it on, and prints a receipt saying what it wrote and how to inspect or
undo it.

Everything else the earlier version of this plan proposed has shipped under other plans, been
replaced by their design, or moved out of scope; see Reconciliation and Non-goals.

## Goals

- A user adds an existing skill folder with one command and no package authoring.
- Each add writes an ordinary workspace package, so the Local tab, `package list`, `package
  inspect`, `package disable`, `package remove`, and the workspace's Git backup all work on it with
  no new code.
- Each add prints a receipt: the skill added, the package it lives in, the files it wrote, what it
  changed in each harness, and the commands to inspect, turn off, and remove it.
- A GitHub URL given to `roborepo add skill` goes through the existing source add and install, with
  the third-party audit's preview and confirmation, instead of a second install path.
- Package rows on the Local and Remote tabs show when a package is only partly installed or
  blocked, which the live-state probes already compute but the portal does not show.

## Non-goals

- Adding rules, hooks, or MCP servers through `roborepo add`. Each raises its own questions (whether
  a workspace package can carry it today, and keeping secret values out of a workspace that is often
  pushed to Git), so they belong in a separate plan if wanted. `roborepo mcp add` keeps working as
  it does.
- Adding permission rules. Permissions are not a package resource type; they come from
  `manifests/inventory/agent-permissions.json` plus the user's personal overrides, listed on the
  Agents page's Permissions tab and applied with `roborepo config permissions`.
- Adding plugins and standalone slash commands, including a slash command for an added skill: only
  built-in packages get command wrappers, so `add` offers no `--command` (see the Decision Log).
- Writing new skills. `/skill-write` owns that, and `package dev create` serves developers.
- A portal add button or form on the Local tab. Part 04b decided that Local has no add: content
  reaches the workspace through `/skill-write`, an agent, or this command.
- Export commands (`package export`, `export-all`). The workspace is already a visible folder the
  user owns and backs up with Git, and a Remote package is reproduced from its source.
- A separate inventory command (`roborepo added`). `package list` marks workspace packages
  `[local]`, and the Local tab lists them.
- "Usually together" collections. See the Decision Log.
- Tracking or syncing changes to the original folder after import. The workspace copy is the source
  of truth once added.
- Project-scoped adds. Packages are machine-wide today.
- Confirmation or auditing for Git content. The audit plan owns it inside the package service.

## Context

### What already ships

| Need | Where it is today |
| --- | --- |
| Install, update, and remove packages from GitHub | `roborepo package source add`, `package install`, `package update`, `package remove` (Part 04); service in `scripts/cli/package-service.mjs` |
| System / Local / Remote tabs, source cards, install and update dialogs, Add Skills from GitHub | Agents page, `portal/config/` (Part 04b) |
| One user folder for local content | The workspace: `workspacePackagesDir` in `scripts/cli/roots.mjs`; registered as the `local` source in `scripts/cli/package-sources.mjs`; moved with `roborepo workspace move` |
| A folder given as a source | Refused; `package source add` takes only a GitHub repo and says to choose the folder as the workspace |
| Scaffolding a workspace package | `createPackage` and `addSkillToPackage` in `scripts/cli/packages.mjs` (`package dev create`, `package dev add-skill`); `--workspace` forces the workspace in a development checkout |
| Writing a new skill with an agent | `/skill-write`, which saves into the workspace and turns the package on |
| Live state per package | `buildPackageLiveState` in `scripts/cli/package-probes.mjs` folds each resource into `present`, `missing`, `external`, `blocked`, or `inactive`, and each package into a status such as `enabled`, `partial`, or `disabled`; `packageStatusSummary` in `scripts/cli/package-status.mjs` |
| Inspecting and removing | `package inspect`, `package status`, `package disable`, `package remove`; removing a Local package leaves its folder untouched |
| Listing user content | `package list` marks workspace packages `[local]` |

### What is missing

- No command turns an existing skill folder into a workspace package. `package dev create`
  scaffolds an empty skill template only.
- No add prints a receipt of what it wrote.
- The portal does not show a package's `partial` or `blocked` status. A search of
  `portal/config/app.js`, `templates.js`, `panels.js`, and `state.js` found no use of either value.

## Proposed design

### The command

```txt
roborepo add skill <folder> [--id <id>] [--off] [--json]
roborepo add skill <github-url> [--json]
roborepo add                      # asks for the skill folder or URL
```

`roborepo add` takes a kind (`skill`) so other kinds can join later without renaming it.

A local add:

1. Checks that the folder holds `SKILL.md`.
2. Picks a package id: `--id`, else the folder's name, as a slug. An id already in the catalog is
   refused with the conflicting package named; nothing is overwritten.
3. Writes `<workspace>/<id>/package.config.json` with one `skill` resource, and copies the folder into the package. The original stays where
   it was.
4. Validates the catalog. On failure it deletes the new package folder and reports the error.
5. Turns the package on through the existing enable path, unless `--off`.
6. Prints the receipt.

A GitHub URL runs the existing `package source add` for the repo, then the existing install for the
package it names (or asks which one when the repo offers several). The install's preview, audit, and
confirmation come from `previewInstall` and `installPackage` in `scripts/cli/package-service.mjs`;
`roborepo add` shows what they return and adds no confirmation of its own. Its receipt follows the
install.

### The receipt

```txt
Added skill: my-reviewer

Package:     my-reviewer (Local, on)
Wrote:       ~/skills/my-reviewer/package.config.json
             ~/skills/my-reviewer/skills/my-reviewer/
Copied from: ./my-reviewer (your copy is unchanged)
Applied:     Claude skills, Codex skills

Inspect:     roborepo package inspect my-reviewer
Turn off:    roborepo package disable my-reviewer
Remove:      roborepo package remove my-reviewer   (leaves the folder in your workspace)
```

`--json` returns the same facts as an object. A partial or blocked install is reported on the
`Applied` line with the reason from the live-state probes, such as a native skill of the same name.

### Where the code goes

- `scripts/cli/add.mjs` (new): parses `roborepo add`, runs the steps above, and prints the receipt.
  It owns no package format of its own.
- `scripts/cli/packages.mjs`: extract the workspace-scaffolding half of `createPackage` into a
  function that takes a finished resource list and source files, so `package dev create` and `add`
  write packages the same way.
- `manifests/platform/cli/command-definitions/add.command.json` (new) and the top-level help, which
  lists `add` among the primary commands.
- `portal/config/`: a `Partly installed` or `Blocked` badge on Local and Remote package rows, from
  the status the packages route already has or gains from `packageStatusSummary`.

## Reconciliation

| Plan | Classification | What it means here |
| --- | --- | --- |
| Part 01, Bundle Skills That Only Work Together (bysyzl1e), completed | Landed dependency | Defines package versus collection; the "Usually together" question is dropped (Decision Log) |
| Part 02, Track What You Turned On (o9zwxuav), completed | Landed dependency | Owns `requires` and the enable path `add` calls |
| Part 04, Get Packages From GitHub (jdsobwn), completed | Landed dependency | Owns sources, install, update, remove, and collision rules; `add` with a URL calls its service |
| Part 04b, Manage Package Sources in the Portal (62hoz5a9), completed | Landed dependency; supersedes this plan's portal design | Shipped tabs as System / Local / Remote, not Custom / Third Party; Local has no add; folders become the workspace, not sources. This plan drops the Custom tab Add button, `Uncategorized`, and the tab work it had assigned itself |
| Audit Every Third-Party Package (4qzo8h0s), backlog | Parallel work, boundary agreed | It removes the Trusted tier and adds audit and confirmation inside `previewInstall`, `installPackage`, and `updatePackage`. This plan only calls those and shows their result, and does not edit `scripts/cli/package-service.mjs`. Its Non-goals say Part 05 builds the portal install screen; Part 04b already built it, so that line is stale there |
| Preserve User Data Across Installations (74h2tlim), backlog | Related, no conflict | Owns profile backup; this plan writes only inside the workspace |
| Package & User-Content CLI Test Guide (package-cli-test-guide), backlog | Related | May reuse this plan's `add` fixtures |

## Implementation checklist

- [x] Extract the workspace-scaffolding step from `createPackage` so it takes a resource list and
      source files; `package dev create` keeps its output.
- [x] Add `scripts/cli/add.mjs` and `add.command.json` with `add skill <folder>`, including
      `--id`, `--off`, and refusal of an existing id or a folder without `SKILL.md`.
- [x] Add the receipt, in text and `--json`, including the partial or blocked reason.
- [x] Route `add skill <github-url>` through `package source add` and the install service.
- [x] Add bare `roborepo add`, which asks for the folder or URL.
- [x] List `add` among the primary commands in top-level help.
- [x] Show `Partly installed` and `Blocked` badges on Local and Remote package rows.
- [x] Update the docs in Documentation impact.
- [x] Settle what `--command` does for a workspace package: dropped from `add` (Open Question 1, answer B).

## Validation

| Check | Proves |
| --- | --- |
| New `scripts/test/add-command-check.mjs`, in a mock home | `add skill <folder>` writes a valid workspace package with one `skill` resource, turns it on, leaves the original folder unchanged, and prints a receipt naming the package, files written, and the three commands |
| Same check | `--id` names the package; `--off` leaves the package off |
| Same check | An existing id or a folder without `SKILL.md` is refused and nothing is written; a failed catalog validation leaves no package folder |
| Same check | A folder add, `package dev create`, or `package dev add-skill` whose name matches a harness's own skill is refused and writes nothing; a GitHub skill of that name is added and reports `partial` with the reason; the native skill is untouched |
| Same check | `package remove <id>` after an add turns it off and leaves the workspace folder, as for any Local package |
| Same check, with the git fixture from `package-source-git-check.mjs` | `add skill <url>` adds the source and installs through the service, and shows the service's confirmation rather than its own |
| `scripts/test/cli-command-catalog-check.mjs` | `add` is registered and appears in top-level help |
| `scripts/test/package-catalog-check.mjs`, `package-lifecycle-check.mjs` | The scaffolding extraction leaves `package dev create` unchanged |
| `npm run test:portal-ui -- package-sources` | A partly installed Local package shows `Partly installed`; a healthy one shows no badge |

Acceptance:

- A user with a `SKILL.md` folder runs `roborepo add skill ./my-skill` and finds it on the Local tab,
  on, without writing a `package.config.json`.
- Every add prints a receipt, and every added package can be inspected, turned off, and removed with
  the existing package commands.
- A GitHub URL goes through the same preview and confirmation as `package install`.

## Decision Log

- **2026-10-24: Three portal tabs.** Decided by the user. Shipped by Part 04b as System / Local /
  Remote.
- **2026-10-24: Remove only outside System.** Decided by the user. Shipped by Part 04b.
- **2026-10-24: Portal add by URL or trusted catalog.** Decided by the user. URL add shipped by
  Part 04b; the trusted catalog is being removed by the audit plan, which audits every import
  instead.
- **2026-11-24: Package-source screens move to Part 04b.** Decided by the user.
- **2026-12-08: Shrink to what is missing.** Directed by the user: Part 05 covers only what is
  missing on top of shipped primitives. Export, `roborepo added`, the portal add button,
  `Uncategorized`, source drift, permission, plugin, and command adds, and the generic manifest
  schema are dropped because the workspace and Part 04b already provide them or replaced the design
  that needed them.
- **2026-12-08: Skills only.** Decided by the user. Rules, hooks, and MCP servers are left to a
  separate plan if wanted.
- **2026-12-08: No "Usually together" collection record.** Decided during promotion. Separate skills
  become separate packages, which already sit together on the workspace card with their own
  switches; a user collection would need a new record type for a grouping the card already shows.
  Revisit only if users ask for one switch over several of their own packages.
- **2026-12-08: Local adds turn on by default.** Decided during promotion, matching `/skill-write`;
  `--off` stages without enabling.
- **2026-12-08: `add` is a root command, not a namespace.** Decided during execution. A namespace
  would make bare `roborepo add` open a one-item menu before asking for the folder; a root command
  asks at once, lists in Primary commands, and still takes the kind (`skill`) as its first word, so
  other kinds can join without a rename.
- **2026-12-08: A URL add turns the package on too.** Decided during execution. Alternatives: install
  only, as `package install` does. Turning it on matches local adds and the receipt's `Applied` line;
  the trust decision is already the install's confirmation, and `--off` works for both.
- **2026-12-08: `--package <id>` and source reuse for URLs.** Decided during execution. A repo with
  several skills asks on a terminal and otherwise needs `--package`; a repo already added as a source
  is reused instead of refused, so a second skill from it is one command.
- **2026-12-08: The skill probe detects a native skill of the same name.** Decided during execution.
  The plan expected the reason to come from the live-state probes, but they only checked the skill
  cache, so a native skill read as `enabled`. Alternatives: compute it only in the receipt. Putting it
  in `probeSkill` (component `blocked`, package `partial`) keeps the receipt, `package status`, the
  enable outcome, and the portal in agreement. `skillHarnessViews` in `package-probes.mjs` is the one
  place that reads each harness's skill entry.
- **2026-12-08: Reword the existing status badge rather than add one.** Decided during execution. The
  Context claim that the portal never shows `partial` was stale: `statusBadges` in `config.mjs`
  already put a raw `partial` badge on every tab. It now reads **Blocked** when a component is
  blocked and **Partly installed** otherwise, with each probe's reason on hover. It stays on every
  tab, System included, because hiding it there would remove a signal that already shipped.
- **2026-12-08: A partly applied add exits 0.** Decided during execution, matching `package enable`,
  which exits 0 on `partial` and 1 when an apply stops on an error; `add` does the same after
  printing the receipt, and `--json` carries `status`, `applyOk`, and the reason.
- **2026-12-08: Copy details.** Decided during execution. The skill takes the package id; the
  description comes from SKILL.md frontmatter (`readSkillFrontmatter`, now exported from
  `package-source-git.mjs`); the category is `added-skills`, as for skills installed from GitHub;
  `.git` is left out and links are dereferenced, so a copied repo never nests in the workspace's Git
  history. `installWithConfirmation` was extracted from `package install` instead of copying its
  confirmation loop; `package-service.mjs` is untouched, as the audit plan boundary requires.
- **2026-12-09: Refuse a name a harness already uses for its own skill.** Decided by the user during
  review. Enable leaves a harness's own skill in place, so a new skill by that name only ever read
  Blocked. A folder add, `package dev create`, and `package dev add-skill` now refuse the name
  before writing (`nativeSkillConflict` in `package-probes.mjs`), and `/skill-write` checks it with
  `roborepo skill inspect` before drafting. A GitHub skill keeps its repo's name, so it is still added
  and reported Blocked; the badge stays for that and for a native folder made after an add.
- **2026-12-09: A Blocked skill package stays on.** Decided by the user during review. A shadowed
  skill usually still loads in another harness, so turning the package off, or refusing to turn it
  on, would take it away there too. The Blocked hover says where it still loads instead.
- **2026-12-08: `add` has no `--command`.** Decided by the user (Open Question 1, answer B). Only
  built-in packages get command wrappers, so the flag always left a workspace package Blocked.
  Installing wrappers for workspace packages (answer A) is a separate install path, left to its
  own plan if wanted.

## Open Questions

None open.

## Not tested

- [x] Bare `roborepo add` asks for the folder on a real terminal and adds what is typed. — Verified by
      agent 2026-12-08 at 00efc513: `script` pseudo-terminal in an isolated home, typing a skill folder
      at "Skill folder or GitHub URL:" → "Added skill: tty-skill", package on, Claude Code and Codex
      applied.
- [x] A URL add on a terminal shows a picker for a repo with several skills, then the install's own
      contents preview and `[y/N]` unverified-source question. — Verified by agent 2026-12-08 at
      00efc513: `script` pseudo-terminal against a two-skill `file://` repo, Enter then "y" → "Which
      one?", "contains:", "Install repo/alpha-one from an unverified source? [y/N]", then the receipt.
- [x] A real GitHub repo installs through `add`. — Verified by agent 2026-12-08 at 00efc513:
      `roborepo add skill https://github.com/anthropics/skills` in an isolated home → exit 2 listing its
      19 skills; with `--package pdf --yes` → "pdf (Remote, on)", installed at c82f95bc9d46, applied to
      Claude Code and Codex.
- [x] The Partly installed and Blocked badges read well on the Agents page's Local tab. Steps: add a
      skill, then create a folder of the same name in `~/.claude/skills` (or add a GitHub skill whose
      name matches one there), open the Agents page, choose Local. Expected: the card shows **Blocked**, and
      hovering it says where the skill still loads, then names the harness's own skill. Needs a person: judging how the badge looks is a
      human judgment; its text and hover are asserted in the package-sources browser spec.
      — Confirmed by the user 2026-12-09: "the badge looks fine"

## Review

### Findings
- [x] `skillHarnessViews` counted any symlink as applied, though enable leaves a link to the user's own folder in place — fixed (37ac1250), with a linked-skill case in `add-command-check.mjs`
- [x] `cli-command-catalog-check.mjs` did not assert `add` in Primary commands — fixed (37ac1250)
- [x] `roborepo add` accepted a value flag with no value (`--id --off` made a package named `true`) and ignored unknown flags — fixed (37ac1250)
- [x] A copy that failed partway left a half-written package folder and a raw stack trace — fixed (1d3b505e), with a dangling-link case
- [x] An apply that stopped on an error still exited 0, unlike `package enable` — fixed (1d3b505e): receipt names the error, exit 1
- [x] The `add.mjs` header said the package is always turned on, though `--off` leaves it off — fixed (d76f8aa3)
- [x] The receipt probed a package without what it `requires`, so an installed dependency read as missing — fixed (f5563ee9), with a requiring-package repo case
- [x] `--command` on a workspace package always reads Blocked — dropped from `add` per the user's answer B
- [x] No test asserted that `add` now refuses `--command` — fixed (c008ab51)
- [x] Review: `--yes=false` read as `--yes` and skipped the install confirmation — fixed in review (1da2da5b)
- [x] Review: a refused add initialized the workspace before refusing — fixed in review (1da2da5b)
- [x] Review: an enable failure after the copy left a kept package with no recovery message — fixed in review (1da2da5b, 3e401120)
- [x] Review: a URL add offered rules-only packages — fixed in review (1da2da5b)
- [x] Review: the receipt's `on` echoed `--off` instead of the package's state — fixed in review (1da2da5b)
- [x] Review: a harness link to a missing skill cache counted as applied — fixed in review (1da2da5b, 3e401120)
- [x] Review: the enable-failure and missing-cache fixes had no test, and the receipt comment still said "when --off" — fixed in review (3e401120)
- [x] Review (the user's request): a folder add could create a skill a harness's own skill shadows, which only ever read Blocked — refused up front in add, dev create, dev add-skill, and /skill-write (77f3a914)
- [x] Review (the user's request): the Blocked hover named only the harness that shadows the skill, so a package still on for Codex read as broken — the hover now leads with where it loads, "On for Codex." (0ebb3dfd)

### Verification
- Validation pass 1 at 00efc513 (fresh-context subagent): 2 actionable fix findings and 1 note, all fixed in 37ac1250; Open Question 1 confirmed as escalated
- Validation pass 2 at 37ac1250 (fresh-context subagent): 2 actionable fix findings and 2 notes (SSH address message, source left added), all fixed in 1d3b505e
- Validation pass 3 at 1d3b505e (fresh-context subagent): 1 actionable fix finding (a comment) and 1 note (`--package`/`--yes` ignored on a folder add), both fixed in d76f8aa3
- Validation pass 4 at d76f8aa3 (fresh-context subagent): 1 actionable fix finding, fixed in f5563ee9 with the note that enable's outcome now names a blocked component's reason; the note asking for a Remote-tab badge assertion was left, since every tab renders through the same `partialBadge`
- Validation: clean on pass 5 at f5563ee9 (fresh-context subagent); only Open Question 1 stays open, escalated
- At f5563ee9: `npm run test:portal-ui -- package-sources` → 12 passed; `add-command-check.mjs`, `package-lifecycle-check.mjs`, `cli-command-catalog-check.mjs`, `package-relationships-check.mjs` → passed
- Validation pass 6 at 93eec9b7 (fresh-context subagent): 1 actionable fix finding, fixed in c008ab51
- Validation: clean on pass 7 at c008ab51 (fresh-context subagent); 2 notes left (stderr match on the `--command` case, already covered by exit 2 and writes-nothing; a long doc line)
- At c008ab51: `add-command-check.mjs`, `docs-reference-check.mjs` → passed; at 93eec9b7: `cli-command-catalog-check.mjs`, `npm run check:prose`, pre-push doctor → passed
- Base merged at b799800d (main 73126dc3); after it: `add-command-check`, `cli-command-catalog-check`, `package-lifecycle-check`, doctor, and `npm run test:portal-ui -- package-sources` (12 passed) → passed
- CI at b799800d failed `agent-run-coverage-check` on ubuntu and macos: the new `add` namespace had no permission bucket. Fixed in f771afe0 (`add` joins the ask bucket, generated permissions re-rendered); not revalidated by the Validator, left to /plan-review
- CI at f771afe0: check (ubuntu-latest), check (macos-latest), windows-installer → success
- Base failure: `package-catalog-check.mjs` fails "tighten should be last in Code Conventions" on `main` in the primary checkout too
- Review: base sync at 73126dc3 → up to date, nothing merged
- Review: Validator pass at f771afe0 (fresh-context subagent) → clean; agent-run-coverage, permission-defaults, and codex-command-permission checks passed
- Review: Validator pass at 1da2da5b → 2 actionable fix findings (missing tests) and 1 note, fixed in 3e401120; Validator pass at 3e401120 → clean, 2 notes left (no stack trace for an internal enable error; the missing-cache test leaves its link)
- Review: at 3e401120, `add-command-check.mjs` and `package-lifecycle-check.mjs` → passed; at 1da2da5b, `package-relationships-check.mjs`, `package-source-git-check.mjs`, and `npm run test:portal-ui -- package-sources` (12 passed) → passed

- Review: Validator pass at 77f3a914 → clean; 1 note left (the dev create no-write assertion runs after the workspace exists). `add-command-check.mjs`, `package-lifecycle-check.mjs`, `docs-reference-check.mjs`, `npm run check:prose` → passed
- Review: CI at 77f3a914 failed check (ubuntu-latest): the package-sources Blocked spec still added a same-named skill, now refused. Fixed in b6ea3e0b (the spec makes the native folder after the add); `npm run test:portal-ui -- package-sources` → 12 passed. The repository-scope spec failed once and passed on retry; this branch does not touch it

- Review: Validator pass at 0ebb3dfd → 2 actionable fix findings (the hover's opening and the "Not loaded in any harness" branch had no assertion) and 1 note (receipt wording), fixed in 8e62ebd1; pass at 8e62ebd1 → 1 actionable fix finding (the receipt's Not applied line dropped apply errors), fixed in 95305a56; pass at 95305a56 → clean, 2 notes left (a long comment line; the apply-error path of `notApplied` has no test)
- Review: at 95305a56, `add-command-check.mjs`, `package-lifecycle-check.mjs`, and `npm run test:portal-ui -- package-sources` (12 passed) → passed; CI at 95305a56 → success (macos-latest was cancelled before any step ran and passed on rerun)
- Review: base sync merged main d3e0ce4c cleanly as a7796efa. Overlap with main: two user docs, the generated Claude and Codex permission files, `agent-permissions.json`, `check-groups.json`; Validator overlap pass at a7796efa → clean (`add` and main's `git trust`/`untrust` both prompt in the inventory and both generated outputs). `agent-run-coverage`, `agent-permission-defaults`, `codex-command-permission`, `docs-reference`, `add-command`, `cli-command-catalog`, `package-lifecycle` checks and pre-push doctor → passed; CI at a7796efa74afb3a79ab6cec7fdbe4e11675855cf → check (ubuntu-latest), check (macos-latest), windows-installer → success

### Result
- Status: complete
- Reviewed implementation commit: a7796efa74afb3a79ab6cec7fdbe4e11675855cf
- Base commit: d3e0ce4c9c8a5f4b148fba4f5b895ee4b04afdd7

### Approval
- Decision: approved
- Reviewed implementation commit: a7796efa74afb3a79ab6cec7fdbe4e11675855cf
- Confirmed by: the user ("Approve a7796efa")

## Documentation impact

- `docs/user/reference/roborepo-cli.md`: the `add skill` command and its receipt.
- `docs/user/reference/config-control-panel.md`: the `Partly installed` and `Blocked` badges, and
  that `roborepo add skill` is how an existing skill folder reaches the Local tab.
- `docs/internal/package-sources.md`: `add` writes ordinary workspace packages and calls the install
  service for URLs.
- `docs/internal/cli-internals.md`: the new `add` command module.

## Completion summary

A user who already has a skill folder (one holding a `SKILL.md`) adds it with
`roborepo add skill <folder>`: the folder is copied into their workspace as an ordinary Local
package, turned on, and a receipt says what was written and how to inspect, turn off, or remove it.
A GitHub URL goes through the existing source add and install, with that install's own preview and
confirmation, and bare `roborepo add` asks for either. A name a harness already uses for its own
skill is refused before anything is written. Package badges on the Agents page now read
**Partly installed** or **Blocked**, with the reason on hover. Landed in main through
kirinmurphy/roborepo-alpha#146.

## Verification

- Landed: main cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce (merge of kirinmurphy/roborepo-alpha#146);
  `roborepo plans landed` found it absorbs the branch tip, and its tree equals the approved commit's.
- Absorbing commit: cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce
- Approved commit: a7796efa74afb3a79ab6cec7fdbe4e11675855cf (human); approval fresh, no authored
  commits after it.
- Gate: CI run 48396772594 on main at cf056c39 passed on check (ubuntu-latest),
  check (macos-latest), and windows-installer.
- Focused checks on main at cf056c39, 2026-12-09: `add-command-check.mjs`,
  `package-lifecycle-check.mjs`, `cli-command-catalog-check.mjs`, and
  `package-relationships-check.mjs` passed.
- `package-catalog-check.mjs` fails locally on "tighten should be last in Code Conventions", the base
  failure recorded under Review. The check is registered in `check-groups.json`; the cause of the
  local failure was not investigated.
- Implementation review: the review's Validator passes ended clean at a7796efa; the landed tree is
  identical, so they were reused rather than repeated.
- Docs of record checked against main: `roborepo-cli.md`, `config-control-panel.md`,
  `package-sources.md`, and `cli-internals.md` describe the command, and the control panel doc the
  badges.
- Not rerun at closure: the `package-sources` browser spec, last recorded passing at 95305a56.
