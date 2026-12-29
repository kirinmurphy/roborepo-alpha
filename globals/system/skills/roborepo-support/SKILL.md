---
name: roborepo-support
description: >
  Work with builtin-managed global agent config from any repo. Use when adding or editing
  shared/exportable skills, skill-backed slash commands, global rules, hooks, settings,
  package-enabled behaviors, MCP entries, or cross-harness parity. Triggers: "add a skill",
  "edit global rules", "roborepo support", "harness config", "skill authoring",
  "skill triggers", "roborepo update", "roborepo doctor". SKIP for changing roborepo's
  own installer, CLI internals, package/apply engine, portal, telemetry, or local/skills/;
  use the repo-local roborepo-development skill for that.
---

# Roborepo Support & Skill Authoring

For work with builtin-managed harness configuration (Claude, Codex, and OpenCode): shared skills, generated
rules, hooks, settings, MCP registration, package-enabled behaviors, and cross-harness
parity. This skill is shared/exportable; it should help users operate roborepo from a
local machine without pulling in the repo-internal platform manual.

If the task changes roborepo implementation internals (`scripts/cli/`, installer
plumbing, package/apply/workspace state, portal, telemetry, local repo-only skills), load
the repo-local `roborepo-development` skill instead.

**Read these first when relevant** (they are the source of truth):
- `README.md` — overview of what's shared and per-harness.
- `docs/user/reference/architecture.md` — relationship, materialization map, sync flow.
- `docs/user/reference/roborepo-cli.md`, `docs/user/reference/roborepo-skills.md` —
  current CLI and skill interface.
- `docs/user/reference/config-collision-handling.md` — conflict rules.
- `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` — hook behavior.

## The skill model (the #1 thing to get right)

The canonical shared source is a package-owned skill resource at
**`globals/packages/<package>/skills/<name>/`**. The required base support skill is the only current
system skill under **`globals/system/skills/roborepo-support/`**. Roborepo materializes shared
skills into the machine-local cache at `~/.roborepo/skills/<name>`, then every enabled harness that
supports skills (currently Claude, Codex, and OpenCode) reads it from its native skill dir via symlink:

- `~/.claude/skills/<name>` -> `~/.roborepo/skills/<name>`
- `~/.codex/skills/<name>` -> `~/.roborepo/skills/<name>`
- `~/.config/opencode/skills/<name>` -> `~/.roborepo/skills/<name>`

These managed cache entries are created by the installer's enumerate-step
(`install-lib.sh:link_global_skills`), called from `install-harness.sh` (once per detected harness),
and `scripts/build/link-global-skills.sh` (run by `roborepo skill sync-global`). Each managed cache
entry carries a `.builtin-managed` marker.

`roborepo doctor --installed` verifies the live cache entry and harness symlinks are current.
`roborepo doctor` (without `--installed`) checks that source dirs exist in the repo.

## Saving a skill from a session

When the user asks to save a workflow from the session as their own skill ("save this as a skill"),
use the `skill-write` skill (the `/skill-write` package). It saves
a package into the user's workspace and turns it on. That is the user's own skill,
not a shared one, so the next section does not apply. If `/skill-write` is off, say so and that it
turns on from the Agents page's System tab or with `roborepo package enable skill-write`.

## Adding a shared skill

Scaffold with `roborepo package dev`, then refresh the shared cache and every supporting harness:
```bash
roborepo package dev create <id> --kind=auto-skill    # or skill-command / standalone-command / empty
roborepo package dev add-skill <package-id> <skill-id> [--command]
roborepo skill sync-global
roborepo skill render-commands                       # when a slash command was added
```
`package dev create` makes a new package with an automatic helper skill, a skill-backed slash
command, or a standalone slash command; `package dev add-skill` adds a skill to an existing package.
For medium-risk skill descriptions, add/update trigger fixtures in the package's
`globals/packages/<package-id>/skill-triggers.json` and run:
```bash
roborepo skill triggers --check
```
If you created a skill out-of-band (via native `init_skill.py` or by hand in `~/.codex/skills/<name>`):
```bash
roborepo skill adopt <name>
```
Inspect before changing ownership:
```bash
roborepo skill inspect <name>
```

Manual add (for reference only — prefer the commands above):
1. Create `globals/packages/<package>/skills/<name>/SKILL.md`
2. Add a `skill` resource to `globals/packages/<package>/package.config.json`
3. For slash commands, add a `slash-command` entrypoint or resource and run
   `roborepo skill render-commands --check`
4. Run `roborepo skill sync-global` to refresh the shared skill cache and harness links
5. Update README/docs tables when the user-facing surface changes
6. Verify: `scripts/doctor.sh --installed --quiet`

A `Write|Edit` PreToolUse hook (`globals/system/hooks/claude/write-guard.mjs`,
registered in `globals/harnesses/claude/hooks-claude.json`) fires from any repo when a path under
`~/.claude` or `~/.codex` is written. For roborepo-owned assets, it reminds that the
repo source is canonical and `roborepo update` refreshes HOME. For mutable root config (`~/.claude/settings.json`,
`~/.codex/config.toml`), it reminds that the active file is local and only portable
defaults should be merged back into the repo baseline. It is a reminder, not a block.

## SKILL.md frontmatter

- `name`: kebab-case, matches the folder name.
- `description`: a `>` block. State plainly WHAT the skill does and WHEN to trigger
  it (include trigger phrases and clear skip conditions). The description is the only
  thing the agent sees when deciding to load the skill — make it discriminating, not
  generic. Body holds the actual instructions, loaded only on invocation.

## Skill structure limits

`roborepo doctor` checks every skill's shape (`scripts/cli/skill-structure.mjs`). It fails on a
built-in skill in a development checkout and warns on a workspace skill:

- `SKILL.md` body stays under 500 lines; move detail into reference files.
- A reference over 100 lines starts with a `## Contents` section, because an agent may preview it
  with a partial read.
- Every file under `references/` is linked from `SKILL.md`.

## References provide depth; SKILL.md provides gates

A skill with named modes routes an agent by prose: the agent reads the mode/reference list, loads
what it names, and does the work. Anything that decides whether the work is *valid* has to survive
that routing, because a rule the agent never loads is a rule that never runs — and the failure is
silent, since the artifact still gets delivered.

Three levels, and each rule belongs to exactly one:

| Level | Holds | Example |
| --- | --- | --- |
| Entry-point gate in `SKILL.md` | The conditions that make completion invalid | "Do not deliver a durable document until the Validator loop passes." |
| Reference | The full procedure, examples, and edge cases | `references/review-loop.md` |
| Deterministic validator in code | Machine-checkable invariants | `modules/plan-suite/naming.mjs` |

Rules for writing them:

- Repeat only enough of an invariant in `SKILL.md` to make skipping the reference visibly
  noncompliant. Do not copy a whole reference into the entry point; the duplicate goes stale.
- List every required reference for each named mode. Reference routing should never be inferred.
- **Load mandatory completion references from the artifact-producing mode.** A finishing step
  reachable only from a mode the user never selects is unreachable in practice. This is the failure
  `roborepo skill audit` reports as `reference unreachable from ...`.
- Do not require a second inferred mode to finish the first. Keep the invocation contract to what
  the user actually types.
- Move any invariant a script can prove into code. Filenames, frontmatter shape, and schema
  correctness do not belong in model memory.
- Keep qualitative review in a read-only pass. The role that writes must not be the role that grades.
- Add regression coverage for routing itself:
  `scripts/test/skill-reference-matrix-characterization-check.mjs` parses these matrices out of the
  prose, and `roborepo skill audit` reports a matrix that no longer parses.

### Pairing another skill

Declare paired skills in a `## Paired Skills` table with `Skill`, `Relationship`, `Load when`, and
`Contributes` columns, and declare the same relationship in the package manifest: `requires` when
the skill cannot meet its contract without the other package, `recommends` when the other improves
the work but is not needed. A fallback, an alternative, or a boundary statement ("`test-harness`
chooses the tests") stays in prose and gets no row. The manifest says which packages are related;
the `Load when` condition says when, and never moves into the manifest. Load
only skills whose guidance materially constrains the actual task; do not infer relevance from a
file path, language mention, or routine record update alone. Substantive requirements, design,
and document authoring differ from recording findings, test results, decisions, and checklists.

- Give each pairing a subject-matter trigger and explicit exclusions where bookkeeping can look
  like authoring. Use "Always" only when every supported path actually needs that guidance.
- Do not load dependencies transitively or invoke a paired skill's entire workflow by default.
  Evaluate each dependency against the work. In particular, editing skill instructions uses this
  maintenance guidance without automatically invoking document or plan authoring.
- Reuse guidance and applicable references already loaded in the conversation. Reread only for
  changed sources, new subject matter, or guidance unavailable in context. Fresh-context reviewers
  still need the rules that apply to their review.
- Decide availability from the skills the session lists. A skill never prompts the user to enable
  a package: the enable-time offer is the one place a recommendation is asked about. An unavailable
  recommendation is skipped and named once in the final report.
- Keep the skills-loaded report accurate: include guidance actually applied, including reuse,
  and applicable skills skipped or unavailable. Do not load anything to populate the report or
  enumerate non-applicable pairings.
- Preserve content constraints and independent review. An enclosing read-only Validator may cover
  multiple applicable rubrics in one reported pass rather than start nested loops; fix and recheck
  findings and keep all testing, lifecycle, and explicit human-approval gates.

`plan-write` and `technical-writing` show this table shape. Routing regression coverage lives in
`scripts/test/skill-reference-matrix-characterization-check.mjs`.

## Editing global rules / behavior

- Generated global rules: edit fragments under `globals/system/rules/shared/`,
  `globals/system/rules/capabilities/<capability>/` (every harness that declares the capability),
  `globals/system/rules/claude/`, or `globals/system/rules/codex/`, then run
  `roborepo config rules --check` (render with `scripts/build/render-rules.sh`).
- Hooks: scripts under `globals/system/hooks/<harness>/` and `globals/harnesses/<harness>/hooks/`,
  registered in `globals/harnesses/claude/hooks-claude.json` and
  `globals/harnesses/codex/hooks-codex.json`. Automated
  "always do X" behaviors must be hooks — the harness runs them, not the model.
- Settings/permissions: portable baselines live in `globals/harnesses/claude/settings.starter.json`,
  `globals/harnesses/codex/config.starter.toml`, and `manifests/inventory/agent-permissions.json`; render/check
  permission outputs with `roborepo config permissions --render` / `--check`.
- After editing a copied/read-mostly asset in repo source, run `roborepo update` to refresh HOME.
  Mutable root config (`settings.starter.json`, `config.starter.toml`) is exported into HOME as
  active local files, not symlinked.
- On collisions between HOME and repo, follow
  `docs/user/reference/config-collision-handling.md` — flag conflicts, don't guess.

## Local Machine Commands

- `roborepo package manage` toggles enabled skills, commands, package behavior, and chat-time output.
- `roborepo update` reapplies copied/rendered config after pulling repo changes.
- `roborepo doctor --installed` checks live `~/.claude`, `~/.codex`, and `~/.roborepo` state.
- `roborepo config root inspect` reports drift between portable baselines and active root config.
- `roborepo web` opens the local portal: repos, agent config, plans, Runtime, and settings.
- `roborepo telemetry report` prints captured token usage; `/telemetry-audit` explains it.
- `roborepo package enable <package-id>` / `package disable <package-id>` wires package-owned MCP, hooks, rules,
  permissions, and command behavior. `roborepo package status <package-id>` shows desired vs. live state.
- `roborepo library` browses and manages packages.
- `roborepo harness list` / `harness enable <id>` / `harness disable <id>` control which harnesses
  RoboRepo manages; `harness withdraw <id>` removes what RoboRepo already wrote into one.
- `roborepo skill audit` reports skill reference-routing problems;
  `roborepo maintenance repair skill-links` removes harness skill links whose cache entry is gone.

## Parity principle

This repo's whole point is parity across every registered harness (currently Claude, Codex, and OpenCode). When you add or change a capability on one harness, ask whether the others need
the mirror, and say so explicitly if you intentionally leave them different. Parity is in
outcome, not mechanism: each harness may implement the same guarantee its own way.
