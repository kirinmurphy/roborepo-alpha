---
id: ryied5wx
next_action: Decide whether isolated runs should be refused or share one root with the harness folders (Open questions), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree:
---

# Installed skill links always point at a skill that exists

## Summary

RoboRepo installs each skill into a cache under its state folder (`~/.roborepo/skills/<name>` by
default) and puts a symlink to that copy in every harness's skills folder (`~/.claude/skills`,
`~/.codex/skills`, `~/.gemini/skills`). If a link points at a copy that no longer exists, the
harness cannot load the skill, and today nothing repairs it: `roborepo update` skips the link,
`roborepo doctor --installed` reports it but sends the user to a cleanup command that finds
nothing.

This plan closes the three gaps that let a broken link appear and then stay:

1. Every write of a skill link into a real harness folder is refused while RoboRepo's state folder
   sits in a temporary directory (the cause).
2. `roborepo update` replaces a broken link that carries a RoboRepo skill's name (the repair).
3. `doctor` and `skill prune-orphans` use one definition of an orphaned link (the report).

A regression test pins each one.

## Context

### The incident

On 2026-12-05 the `telemetry-marker` skill could not load in Claude, Codex, or Gemini. In all three
harness skills folders, `telemetry-marker` was a symlink to
`/private/tmp/claude-501/<session>/scratchpad/dev-state/skills/telemetry-marker`, a folder that no
longer existed. The links were dated Oct 5. The user removed the three links and ran
`roborepo update`, which recreated them pointing at `~/.roborepo/skills/telemetry-marker`.

`dev-state` appears nowhere in the repository. The most likely cause, not confirmed, is an agent
session that set `ROBOREPO_STATE_ROOT` to its scratchpad while `HOME` stayed the user's real home.
Which session or command did it is unknown.

### Terms

| Term | Meaning |
| --- | --- |
| State root | RoboRepo's machine-local state folder: `ROBOREPO_STATE_ROOT` when set, else `~/.roborepo` (`scripts/cli/roots.mjs`) |
| Skill cache | `<state root>/skills/<name>`: the copy every harness link points at (`stateSkillsDir`, `scripts/cli/state-paths.mjs`) |
| Harness skills folder | `~/.<harness>/skills`, always resolved from `HOME`, never from the state root |
| Isolated run | A command run with the state root in a temporary directory and `HOME` still real |
| Orphaned link | A symlink in a harness skills folder whose target does not exist |

## Current state

### Two roots, one link

The skill cache follows the state root, but the folder the link is written into follows `HOME`:

```mermaid
flowchart LR
  env["ROBOREPO_STATE_ROOT=/private/tmp/.../dev-state<br/>HOME=/Users/me (real)"]
  env --> cache["skill cache<br/>/private/tmp/.../dev-state/skills/telemetry-marker"]
  env --> link["harness link<br/>/Users/me/.claude/skills/telemetry-marker"]
  link -- points at --> cache
  cache -. "temp folder cleaned up" .-> gone["target gone: skill cannot load"]
```

| Writer | Cache location | Link location |
| --- | --- | --- |
| `setSkillInstalled` / `linkSkillView` in `scripts/cli/config-mutate.mjs` (built-in and package skills; used by `package reconcile`, package enable/disable, and the portal's skill toggle) | `stateSkillsDir` (state root) | `HARNESS_SKILL_DIRS`, from provider manifests expanded against `os.homedir()` |
| `applyWorkspaceSkills` / `linkHarnessSkill` in `scripts/cli/workspace-resources.mjs` (the user's workspace skills) | `<state root>/skills` | `os.homedir()/.<harness>/skills` |
| `link_global_skills` / `link_skill_view` in `scripts/install/install-lib.sh` (the `roborepo-support` skill during install, update, and repair) | `${HOME}/.roborepo/skills`, ignoring `ROBOREPO_STATE_ROOT` | `<harness home>/skills` |

The shell installer is consistent with itself but not with Node: under an overridden state root it
fills a cache that Node never reads.

### The existing guard

`scripts/cli/harness-write-guard.mjs` (added 2026-10-22, after the Oct 5 links) already refuses
harness writes during an isolated run. `assertHarnessWriteAllowed()` is called from:

- `enablePackage`, `disablePackage`, `reapplyPackage`, `retireStrandedPackage`, and
  `reconcileEnabledPackages` in `scripts/cli/packages.mjs`;
- `scripts/cli/presets.mjs` and `scripts/cli/root-config-writes.mjs`;
- `scripts/install/main.sh` before its first write (so `roborepo update` is covered).

Writers that reach a harness skills folder without passing through it:

- the portal's skill toggle (`mutateSkill` in `scripts/cli/telemetry.mjs`), which calls
  `setSkillInstalled` directly;
- `scripts/cli/workspace-resources.mjs` run as a script, which calls `applyWorkspaceAssets`;
- `scripts/install/repair.sh` and `scripts/install/install-harness.sh`, which call
  `link_global_skills` without running the guard.

The guard only recognizes temporary directories (`os.tmpdir()`, `/tmp`, `/private/tmp`,
`/var/folders`, `/private/var/folders`). The incident's scratchpad was under `/private/tmp`, so it
would be caught today on the guarded paths.

`docs/internal/test-scenarios.md` tells testers to `export ROBOREPO_STATE_ROOT=/tmp/...` without
isolating `HOME`, which is exactly the isolated-run shape.

### Repair: update skips the broken link

`roborepo update` runs `scripts/install/main.sh`, which calls `package reconcile`, which reaches
`linkSkillView` for each enabled skill. `linkSkillView` replaces a symlink only when its target
starts with the current `stateSkillsDir`. A link into an old or temporary cache returns
`conflict`, which `setSkillInstalled` prints as `skip (native skill)`. `linkHarnessSkill` does the
same for workspace skills. The shell's `link_skill_view` prints `skip (unmanaged symlink)`.

### Report: doctor and prune-orphans disagree

| Command | Counts a link as orphaned when |
| --- | --- |
| `roborepo doctor --installed` (`scripts/doctor.sh`, inline Bash loop) | It is a symlink and its target does not exist, whatever the target |
| `roborepo skill prune-orphans` (`findOrphanSkillLinks`, `scripts/cli/skill-prune-orphans.mjs`) | Its target does not exist **and** lies inside the current `stateSkillsDir` |
| `roborepo update`'s report (`printOrphanSkillHint`, `scripts/cli/update-report.mjs`) | Same as prune-orphans, and only prints a hint |

In the incident, doctor flagged all three links and told the user to run `prune-orphans`, which
printed `ok: no orphaned skill links found`.

`pruneSkillViews` in `scripts/cli/config-mutate.mjs` has no callers.

### Tests

`scripts/test/config-mutate-skill-characterization-check.mjs` and every other skill-link check set
`ROBOREPO_STATE_ROOT` to `<HOME>/.roborepo`, so the split is never exercised.
`scripts/test/harness-write-guard-check.mjs` tests the guard's decision, not that each writer
calls it.

## Goals

- No RoboRepo command can create a harness skill link whose target lives in a temporary state root
  while `HOME` is real.
- `roborepo update` repairs a broken link that carries the name of a skill RoboRepo installs.
- `doctor --installed`, `skill prune-orphans`, and `update` count the same links as orphaned, and
  the command doctor recommends removes everything doctor reported.
- Tests fail if any of the three regresses.

## Non-goals

- Finding which session created the Oct 5 links.
- Changing where harness skills folders live, or adding a `HOME`-like override for them.
- Touching a dangling symlink whose name is not a RoboRepo skill and whose target is outside the
  skill cache: it belongs to the user.
- Repairing other harness resources (commands, hooks, settings); the guard already covers their
  writers.

## Proposed design

### 1. Refuse skill-link writes during an isolated run

Recommended option; see Open questions for the alternative.

- Call `assertHarnessWriteAllowed(target)` in `linkSkillView` and in `linkHarnessSkill` before any
  link is created, replaced, or removed. Putting it at the link writer, not at each caller, covers
  the portal toggle and the direct script run, and any future caller.
- Run `node scripts/cli/harness-write-guard.mjs` near the top of `scripts/install/repair.sh` and
  `scripts/install/install-harness.sh`, as `main.sh` already does.
- Make the shell installer's cache path agree with Node: `link_global_skills` and the
  relink case in `link_skill_view` use `$(cli_state_dir)/skills` instead of
  `${HOME}/$(cli_state_dirname)/skills`. Behind the guard, this cannot produce a link into a
  temporary folder, and it removes a second cache that Node never reads.
- Update `docs/internal/test-scenarios.md` so its isolated-onboarding recipes set `HOME` to a
  throwaway folder alongside `ROBOREPO_STATE_ROOT`.

### 2. Update heals a broken RoboRepo-named link

A symlink whose target does not exist cannot be a working user skill, so replacing it loses
nothing. In `linkSkillView` (and `linkHarnessSkill` for workspace skills), treat a symlink as
replaceable when either:

- its target starts with the current skill cache (today's rule), or
- its target does not exist. The caller only reaches this point for a name it is installing, so
  the name is already known to be a RoboRepo skill.

A symlink to an existing folder outside the cache, or a real directory without the
`.builtin-managed` marker, is still left alone and reported as `skip (native skill)`.

Apply the same rule in the shell's `link_skill_view`: `[[ -L path && ! -e path ]]` relinks instead
of printing `skip (unmanaged symlink)`.

### 3. One definition of an orphaned link

`findOrphanSkillLinks` in `scripts/cli/skill-prune-orphans.mjs` becomes the only definition. A
symlink in a harness skills folder is an orphan when its target does not exist **and** either:

- the target lies inside the current skill cache (a skill removed from RoboRepo), or
- the link's name is a skill RoboRepo knows: a built-in skill, a package skill, or a workspace
  skill (a link left by an old or temporary cache).

Callers:

- `scripts/doctor.sh` replaces its inline loop with a call to this function, printing the same
  lines it prints today, so it no longer counts the user's own dangling links.
- `skill prune-orphans` uses it unchanged.
- `roborepo update` removes the orphans it finds after reconcile and prints each removal, instead of
  printing a hint. Step 2 already relinks any orphan for a skill still enabled, so what remains are
  links to skills no longer installed.

Remove `pruneSkillViews` from `config-mutate.mjs` if the new definition replaces its purpose; it
has no callers today.

## Implementation plan

- [ ] Write the regression tests below first and confirm each fails on the current code.
- [ ] Guard `linkSkillView` and `linkHarnessSkill` with `assertHarnessWriteAllowed(target)`.
- [ ] Run the guard in `scripts/install/repair.sh` and `scripts/install/install-harness.sh`.
- [ ] Point the shell installer's skill cache at `$(cli_state_dir)/skills`.
- [ ] Let `linkSkillView`, `linkHarnessSkill`, and the shell `link_skill_view` replace a dangling
      symlink.
- [ ] Widen `findOrphanSkillLinks` to the shared definition and call it from `scripts/doctor.sh`.
- [ ] Have `roborepo update` remove the orphans it finds and report them; drop
      `printOrphanSkillHint`.
- [ ] Remove `pruneSkillViews` if nothing needs it.
- [ ] Update `docs/internal/test-scenarios.md` and the docs listed under Documentation impact.

## Validation

### Regression tests

Each test runs Node or the CLI in a child process with a throwaway `HOME`; none touches the real
`~/.claude`, `~/.codex`, or `~/.gemini`. Extend
`scripts/test/config-mutate-skill-characterization-check.mjs` or add a sibling check, and register
it in `scripts/test/test-cli.sh` beside the existing skill-link checks.

The first test needs a `HOME` the guard treats as real. The guard treats any `HOME` inside a
temporary folder as isolated, and `fs.mkdtempSync(os.tmpdir())` lands in `/var/folders` on macOS,
so that `HOME` would disarm it. Create the stand-in home under the checkout's `.tmp/` folder
(gitignored, outside every temp root) and remove it in `finally`. Do not copy
`harness-write-guard-check.mjs`'s use of the developer's real `HOME`: if this regression returned,
the test would write links there.

| Test | Setup | Assertion |
| --- | --- | --- |
| Isolated run writes no link | `HOME` = fresh folder under `<checkout>/.tmp/` with `.claude/` and `.codex/`; `ROBOREPO_STATE_ROOT` = fresh `os.tmpdir()` folder; call `setSkillInstalled(id, true)`, then run `workspace-resources.mjs` with one workspace skill | Both refuse with the guard's message, and `<HOME>/.claude/skills` and `<HOME>/.codex/skills` hold no entry pointing outside `HOME` |
| Every link stays inside its home | Normal run with `HOME` and state root both throwaway; enable a skill | Every symlink in `<HOME>/.<harness>/skills` resolves to a path inside `HOME`'s state root |
| Update heals a broken link | Create `<HOME>/.claude/skills/<id>` as a symlink to a missing folder outside the cache; call `setSkillInstalled(id, true)` | The link now points at `<state root>/skills/<id>` and resolves |
| A user's working link is kept | Same, but the symlink points at an existing folder outside the cache | The link is unchanged and the output says `skip (native skill)` |
| Doctor and prune-orphans agree | Seed a dangling RoboRepo-named link, a dangling link into the cache, and a dangling user link with an unknown name; run `findOrphanSkillLinks`, `roborepo doctor --installed`, then `roborepo skill prune-orphans --apply` | Doctor and `findOrphanSkillLinks` report exactly the first two; `--apply` removes exactly those two; the user link remains |
| Shell installer agrees | Run `scripts/install/repair.sh` with a throwaway `HOME` and `ROBOREPO_STATE_ROOT=<HOME>/.roborepo-alt` | `roborepo-support` links point into `<HOME>/.roborepo-alt/skills` |

### Acceptance criteria

- With `ROBOREPO_STATE_ROOT` in a temporary directory and `HOME` real, every command that writes
  harness skill links (package enable, reconcile, update, repair, the portal toggle, workspace
  apply) refuses with the guard's message and writes nothing.
- After a broken `telemetry-marker`-style link is seeded in a throwaway home, one `roborepo update`
  leaves a working link and prints no `skip` line for it.
- `roborepo doctor --installed` and `roborepo skill prune-orphans` list the same links; after
  `prune-orphans --apply`, doctor reports no orphans.
- The checks above and the existing skill-link and guard checks pass:
  `node scripts/test/config-mutate-skill-characterization-check.mjs`,
  `node scripts/test/harness-write-guard-check.mjs`, and the new checks. This change touches the
  install and update flow, so CI's full gate runs on the pull request.

## Risks

| Risk | Mitigation |
| --- | --- |
| A dangling link the user made by hand carries a RoboRepo skill's name and is replaced | It pointed at nothing, so no working skill is lost; update prints the relink |
| Moving the shell cache to `cli_state_dir` orphans links made under `~/.roborepo/skills` on machines that set a non-temporary `ROBOREPO_STATE_ROOT` | The heal in step 2 relinks them on the next update |
| Doctor stops reporting dangling links that are not RoboRepo's | Intended: they are the user's; doctor recommends a command that would not touch them |
| `doctor.sh` gains a Node call | It already runs inline Node for harness capability paths |

## Open questions

**How should a run with only the state root overridden be handled?** This is the design choice for
the cause.

| Option | What happens on an isolated run | Cost |
| --- | --- | --- |
| **A. Refuse (recommended)** | Every skill-link writer goes through the existing guard and refuses | Small: reuses `harness-write-guard.mjs`, which already protects every other harness write |
| B. Shared root | Derive the harness skills folders from the same root as the cache, for example by adding a harness-home override that defaults to `HOME` and follows the state root when set | New path-resolution rule across every provider manifest; isolated runs would silently write somewhere the harness never reads |

Recommendation: A. It solves the incident with the guard that already exists, and isolated runs
fail loudly instead of quietly doing nothing useful.

**Should the guard recognize more than temporary directories?** Today it refuses only when the
state root is inside a known temp folder. A state root in, say, `~/scratch/x` with a real `HOME`
still splits, but nothing cleans that folder up automatically, so links keep working. Recommendation:
keep the temp-folder rule; step 2's heal repairs the remaining case if that folder is later deleted.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/test-scenarios.md` | Isolated-onboarding recipes set a throwaway `HOME` with `ROBOREPO_STATE_ROOT` |
| `docs/user/reference/config-collision-handling.md` ("Isolated runs") | Say that skill links are among the harness writes refused |
| `docs/internal/skills-and-commands.md` (install/update skill linking) | Add that update replaces a broken link at a RoboRepo skill name and removes orphaned links, and that `doctor --installed` and `skill prune-orphans` count the same links |

## Decision Log

- 2026-12-05: The repair rule replaces any dangling symlink at a skill name RoboRepo is installing,
  rather than also checking the old target path, because a link to nothing cannot be a working user
  skill.
- 2026-12-05: `roborepo update` removes orphans instead of printing a hint. Orphans are dangling by
  definition, and update is where they appear.
