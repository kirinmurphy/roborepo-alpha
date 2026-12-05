---
id: ryied5wx
next_action: Run /plan-review on this plan. Implementation and validation are done; PR #125 holds the work, and the one open Not tested entry (Windows installer heal) needs a person with a Windows machine.
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree: packages-harness-skill-link-integrity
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
| `link_global_skills` / `link_skill_item` / `link_skill_view` in `scripts/install/install-lib.sh` (the `roborepo-support` skill during install, update, and repair) | `${HOME}/.roborepo/skills`, ignoring `ROBOREPO_STATE_ROOT` | `<harness home>/skills` |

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
- `scripts/cli/workspace-resources.mjs` run as a script, which calls `applyWorkspaceAssets`
  (`main.sh` runs it after its own guard; `roborepo workspace` reaches it after the guarded
  `reconcileEnabledPackages`, so only a direct run is unguarded);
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
- Widening the guard beyond temporary directories (see Decision Log).
- Touching a dangling symlink whose name is not a RoboRepo skill and whose target is outside the
  skill cache: it belongs to the user.
- Repairing other harness resources (commands, hooks, settings); the guard already covers their
  writers.
- Uninstall's managed-link match. `is_builtin_skill_link` and the link check near the top of
  `scripts/install/uninstall-lib.sh` recognize a skill link by the pattern
  `*/.roborepo/skills/*`, so they already miss Node-written links under a state root with another
  folder name. That gap predates this plan and is separate work.

## Proposed design

### 1. Refuse skill-link writes during an isolated run

- In `scripts/cli/config-mutate.mjs`, call `assertHarnessWriteAllowed(target)` in `linkSkillView`
  before it creates or replaces a link, and in `setSkillInstalled`'s disable branch before it
  removes a harness entry. Guarding at the writer, not at each caller, covers the portal toggle and
  any future caller.
- In `scripts/cli/workspace-resources.mjs`, call `assertHarnessWriteAllowed(target)` in
  `linkHarnessSkill` before it removes or creates anything. This covers the direct script run.
- Run `node scripts/cli/harness-write-guard.mjs` near the top of `scripts/install/repair.sh` and
  `scripts/install/install-harness.sh`, before their first write, as `main.sh` already does.
- Make the shell installer's cache path agree with Node: in `scripts/install/install-lib.sh`,
  `link_global_skills` sets `cache_home` to `$(cli_state_dir)/skills`, and the relink patterns in
  `link_skill_item` and `link_skill_view` match `$(cli_state_dir)/skills/*` instead of
  `${HOME}/$(cli_state_dirname)/skills/*`. Behind the guard this cannot produce a link into a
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

- `scripts/doctor.sh` replaces its inline orphan loop with a Node call to this function, printing
  the same `orphan: <link> -> <target> (target gone)` lines it prints today, so it no longer counts
  the user's own dangling links. Move the orphan-report comment, which today sits above the
  unrelated capability-parity check, next to the new call.
- `skill prune-orphans` uses it unchanged.
- `roborepo update` removes the orphans it finds after the install step and prints each removal,
  replacing `printOrphanSkillHint` in `scripts/cli/update-report.mjs`. Under `--dry-run` it prints
  what it would remove and removes nothing. Step 2 already relinks any orphan for a skill still
  enabled, so what remains are links to skills no longer installed.

Remove `pruneSkillViews` from `config-mutate.mjs`: it has no callers, and the shared definition
covers its purpose.

## Implementation plan

- [x] Write the regression tests below first and confirm each fails on the current code.
- [x] Guard `linkSkillView`, `setSkillInstalled`'s disable branch, and `linkHarnessSkill` with
      `assertHarnessWriteAllowed(target)`.
- [x] Run the guard script in `scripts/install/repair.sh`, `scripts/install/install-harness.sh`, and `scripts/build/link-global-skills.sh` (`skill sync-global`).
- [x] Point the shell installer's skill cache and relink patterns at `$(cli_state_dir)/skills`
      (`link_global_skills`, `link_skill_item`, `link_skill_view`).
- [x] Let `linkSkillView`, `linkHarnessSkill`, and the shell `link_skill_view` replace a dangling
      symlink.
- [x] Widen `findOrphanSkillLinks` to the shared definition and call it from `scripts/doctor.sh`.
- [x] Have `roborepo update` remove the orphans it finds (dry-run aware) and report them; drop
      `printOrphanSkillHint`.
- [x] Remove `pruneSkillViews`.
- [x] Update `docs/internal/test-scenarios.md` and the docs listed under Documentation impact.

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
| Isolated shell run writes no link | Same `HOME` and state root; run `scripts/install/repair.sh` | It exits nonzero with the guard's message and creates no harness skill link |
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
- `roborepo update --dry-run` lists orphans it would remove and leaves them in place.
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

## Review

### Findings

- [x] `roborepo update`'s orphan step (dry-run relink projection, removal after install) had no
      automated test — fixed (aebd6076): case 9 drives `update --dry-run` and `update`
- [x] `skill prune-orphans` help text still described the old cache-only rule — fixed (d8cca4fd)
- [x] (review, actionable fix) `scripts/doctor.sh` `check_managed_skill` and the stale-cache sweep
      still expect `${HOME}/${STATE_DIRNAME}/skills`, so with a non-default `ROBOREPO_STATE_ROOT`
      doctor fails the correct `roborepo-support` links the shell installer now writes into the
      state root — fixed in review (ce17a425); case 7 asserts doctor accepts those links
- [x] (review, actionable fix) A relative `ROBOREPO_STATE_ROOT` resolved differently in the shell
      (`cli_state_dir`, logical `$PWD`, no `..` collapse) and in Node, and a shell started by Node
      from another folder re-resolved it — fixed in review (3dad3ef3): shell normalizes like
      `path.resolve`, `roots.mjs` passes the resolved root to children; case 10 covers both
- [x] (review, actionable fix) `scripts/doctor.sh` still declared the now-unused `STATE_DIRNAME` —
      fixed in review (2601443e)
- [x] (review, actionable fix) No test compared the shell's spelling of an absolute or HOME-derived
      state root with Node's — fixed in review (e8428eb2, 885e46f3); case 10 now checks absolute,
      relative, `/-n`, and trailing-slash HOME spellings

### Verification

- Validation pass 1 at 776ab6b8 (fresh-context subagent): 1 actionable finding, fixed in aebd6076;
  its two notes (doctor reading a crashed orphan module as clean, update ignoring removal
  failures) fixed in the same commit
- Validation pass 2 at aebd6076 (fresh-context subagent): 1 actionable finding, fixed in d8cca4fd;
  its note (doctor counting stderr as orphan lines) fixed in the same commit
- Validation: clean on pass 3 at d8cca4fd (fresh-context subagent)
- Gates at 776ab6b8, outside the sandbox: `bash scripts/test/test-cli.sh --quiet` → 431 passed, 0
  failed; `bash scripts/test/test-install-collisions.sh --quiet` → all passed;
  `bash scripts/doctor.sh --quiet` → passed. At d8cca4fd: `node scripts/test/skill-link-integrity-check.mjs` → ok (9 cases)
- End-to-end in a throwaway home: a seeded broken `telemetry-marker` link in `.claude` and `.codex`
  was relinked by one `roborepo update` with no `skip` line; `update --dry-run` listed it as
  `would relink`, the cache orphan as `would remove`, and removed nothing
- Review sync: `roborepo plans sync-base` merged main a41408d8 (32ea6738) and later main 483dcbf3
  (c37a4bbb), both without conflicts; `skill-link-integrity-check` stays registered in `test-cli.sh`
- Review Validator passes (fresh-context subagent): pass 1 at 32ea6738, 1 actionable (fixed
  ce17a425); pass 2 at ce17a425 clean (comment note fixed a7c88fc6); pass 3 at 52151e1b, 1
  actionable (fixed 3dad3ef3); pass 4 at 7f934a99, 1 actionable (fixed 2601443e; absolute-root note
  fixed e8428eb2); pass 5 at e8428eb2, 1 actionable test gap (fixed 885e46f3); pass 6 at 885e46f3
  clean; pass 7 at c37a4bbb (after the base merge) clean
- Each review fix's new assertion was run against the code before the fix and failed there
- At c37a4bbb: `bash scripts/test/test-cli.sh --quiet` → 425 passed, 0 failed (outside the
  sandbox); `node scripts/test/skill-link-integrity-check.mjs` → ok (11 cases);
  `bash scripts/test/test-install-collisions.sh --quiet` → all passed at 885e46f3
- CI on PR #125 at c37a4bbb: `check (ubuntu-latest)`, `check (macos-latest)`,
  `windows-installer` → success
- Not tested: the Windows broken-link repair check was deferred to [[0pzhhong]] by the user's
  decision (Decision Log); nothing else is open
- Approval: the user chose "Approve c37a4bbb" when asked for exact-commit approval in the review
  session on 2026-12-05

### Result

- Status: complete
- Reviewed implementation commit: c37a4bbbc7114cab75c16e7d2310889974b7b7a9
- Base commit: 483dcbf3af96c9d186294398db9607fbde461591

### Approval
- Decision: approved
- Reviewed implementation commit: c37a4bbbc7114cab75c16e7d2310889974b7b7a9
- Confirmed by: human

## Open questions

None.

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
- 2026-12-05 (user decision): An isolated run is refused rather than given a shared harness root.
  The existing guard already protects every other harness write, and a shared root would add a new
  path rule to every provider manifest while writing links no harness reads.
- 2026-12-05 (user decision): The guard keeps recognizing only temporary directories. A state root
  elsewhere is not cleaned up automatically, so its links keep working, and step 2's heal repairs
  them if that folder is later deleted.
- 2026-12-05: `scripts/build/link-global-skills.sh` (`roborepo skill sync-global`) also runs the
  guard. Alternatives: leave it unguarded as the plan's writer table did. It calls
  `link_global_skills`, whose cache now follows the state root, so leaving it out would have opened
  a new path to the very link this plan prevents. The regression test covers it.
- 2026-12-05: `setSkillInstalled` turns a guard refusal into `{ ok: false, message }` instead of
  throwing. Alternatives: let it throw. Its callers (the portal skill toggle, package skill
  components) already read `ok`/`message`, so a result keeps the portal's error toast instead of a
  500.
- 2026-12-05: `update --dry-run` reports an orphan whose skill the install step would link as
  `would relink`, not `would remove`. Alternatives: list every orphan as a removal. A dry run skips
  the install step, so without the projection it named the broken `telemetry-marker` links as
  removals while the real update relinks them (seen in the end-to-end check).
- 2026-12-05: The Windows installer (`scripts/install/install-windows.ps1`) is unchanged. It always
  caches under `%USERPROFILE%\.roborepo` (it never reads `ROBOREPO_STATE_ROOT`), so it cannot link
  into a temporary state root, and a dangling link fails `Test-Path`, so it falls through to the
  forced `New-Item -ItemType SymbolicLink` and is replaced.
- 2026-12-05: `linkSkillView` and `linkHarnessSkill` match the cache by `<cache>/` (with the
  separator) rather than a bare prefix, so a sibling such as `skills-old/` is not mistaken for the
  cache. A link there that dangles is still healed by the dangling rule.
- 2026-12-05 (user decision): The Windows broken-link repair check moves out of this plan to
  "Verify installation, updates, and removal on Windows" (`os-windows-lifecycle-coverage`,
  [[0pzhhong]]), which runs the real installer on a Windows runner. Alternatives: a person runs it
  by hand now, or this plan adds a Windows CI step. Asked during review: "we have a plan to support
  windows once there is windows support, can you add the requirement to that plan and then remove
  it or defer it from this plan?"

## Not tested

None in this plan. The Windows broken-link repair check is deferred to [[0pzhhong]] (see Decision
Log, 2026-12-05 user decision).

## Completion

Landed through PR #125 on 2026-12-05. RoboRepo now refuses every skill-link write into a real home
while its state folder sits in a temporary directory, `roborepo update` repairs a broken link at a
RoboRepo skill's name, and `doctor --installed`, `skill prune-orphans`, and `update` count the same
links as orphaned, with `update` removing them. The shell installer and Node resolve the state
folder the same way, including relative and oddly spelled paths. All goals are met; the Windows
installer's repair is verified by the Windows lifecycle plan instead.

## Verification

- Approved commit: c37a4bbbc7114cab75c16e7d2310889974b7b7a9 (fresh at close)
- Absorbing commit: 4ce6f68809580c09a6e5028e873e03f926fbf002
- The absorbing commit's files are identical to the approved commit (`git diff --stat` empty)
- CI at 4ce6f688 on main: `check (ubuntu-latest)`, `check (macos-latest)`, `windows-installer` →
  success
- At the landed tree: `node scripts/test/skill-link-integrity-check.mjs` → ok (11 cases);
  `node scripts/test/config-mutate-skill-characterization-check.mjs` → ok;
  `node scripts/test/harness-write-guard-check.mjs` → ok
- Docs of record checked against the landed code (review Validator pass 7, identical tree):
  `docs/internal/test-scenarios.md`, `docs/user/reference/config-collision-handling.md`,
  `docs/internal/skills-and-commands.md`, and both command-definition descriptions
- Implementation review reused from the review's clean Validator pass 7 at c37a4bbb, whose tree is
  the landed tree
- Not verified here: the Windows installer replacing a dangling link (deferred to [[0pzhhong]])
