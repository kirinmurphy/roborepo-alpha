---
id: 85symnc6
next_action: Run /plan-promote on this plan to confirm the prose check group and the sandbox-safe rules check, then implement `npm run check:prose`.
blocked_by: []
depends_on: []
related: ["glaslex3", "permva27"]
reviewed_commit: 6f420d7ffe25c093eb0124d01c9c0df9848c73e5
worktree:
---

# Run the Prose Checks as One Command Without a Permission Prompt

## Summary

When an agent changes only skill text, rule text, or docs in this repo, it runs a fixed set of
checks: the plan-suite, skill, and response-output check files, the rendered-rules check, and the
skill audit. Agents build that set by hand as a shell loop, and the loop asks for permission
every time it runs, including during `/plan-close`.

This plan turns the set into one named command, `npm run check:prose`, with one allow entry in
the permissions manifest that renders an allow rule for every supported harness: Claude, Codex,
and Gemini. The command changes nothing on disk, and it works inside a harness's sandbox, so a
sandboxed harness can run it too.

## Context

### The loop agents run today

```bash
for f in plan-suite response-output skill; do node scripts/test/run-checks.mjs --filter $f 2>&1 | tail -3; done
roborepo config rules --check 2>&1 | tail -2
roborepo skill audit >/dev/null 2>&1; echo "skill audit exit $?"
```

| Part | Runs in Claude's sandbox | Prompts in Claude | Why |
| --- | --- | --- | --- |
| `node scripts/test/run-checks.mjs --filter …` | Yes | No | Sandboxed shell commands are allowed whatever their shape |
| `roborepo config rules --check` | No | Yes | `roborepo config` is a whole-namespace entry in the ask group `mutate-harness-config` in `manifests/inventory/agent-permissions.json` |
| `roborepo skill audit` | No | Yes | `roborepo skill` is in the same ask group |

Two other facts shape the design:

- **The loop writes a file.** Without `--check`, `roborepo skill audit` rewrites
  `docs/internal/skill-invocation-audit.md` (`scripts/cli/skill-audit.mjs`, where `write` is true
  unless `--check` is passed). A check step should never do that.
- **The rules check fails inside the sandbox.** `scripts/build/render-rules.sh` creates its
  temporary file with a bare `mktemp`. On macOS that file lands in the per-user folder under
  `/var/folders/…/T`, which the sandbox blocks:

  ```text
  $ bash scripts/build/render-rules.sh --check
  mktemp: mkstemp failed on <per-user-temp>/tmp.XXXXXXXXXX: Operation not permitted
  ```

  `bin/roborepo skill audit --check` and `run-checks.mjs` already pass inside the sandbox.

### The check files the loop selects

The three `--filter` substrings select these 17 files today:

| Filter | Files |
| --- | --- |
| `plan-suite` | `plan-suite-canonical-check.mjs`, `plan-suite-check.mjs`, `plan-suite-commands-check.mjs`, `plan-suite-findings-check.mjs`, `plan-suite-repair-check.mjs`, `plan-suite-report-check.mjs`, `plan-suite-skills-check.mjs` |
| `skill` | `config-mutate-skill-characterization-check.mjs`, `skill-link-integrity-check.mjs`, `skill-package-boundaries-check.mjs`, `skill-reference-matrix-characterization-check.mjs`, `skill-reference-observer-check.mjs`, `skill-structure-check.mjs`, `skill-trigger-fixtures-check.mjs`, `skill-trigger-fixtures-shipping-check.mjs`, `skill-visibility-count-file-check.mjs` |
| `response-output` | `response-output-rules-check.mjs` |

`plan-suite-skills-check.mjs` matches both the first and second filters, so the loop runs it twice.
Substring matching also picks up any new file whose name happens to contain `skill`.

## Goals

- One command runs the prose-tier checks and exits nonzero when any of them fails.
- Claude, Codex, and Gemini all run it without a permission prompt, from one allow entry in
  `manifests/inventory/agent-permissions.json`.
- It passes inside a harness's OS sandbox (Claude's shell sandbox, Codex's sandbox), so no step
  has to run outside it.
- The command changes no tracked file.
- The set of check files lives in one place a reviewer can read.

## Non-goals

- Changing the shared Validation Gates rule (`globals/system/rules/shared/08-validation-gates.md`)
  or the `/plan-close` skill. Both ship to every repo, and this command exists only in RoboRepo's
  development checkout (`scripts/test/` is not in `package.json` `files`).
- Picking checks per edited file. The roborepo-development skill's advice to run the checks that
  read the edited file stays; this command is the fixed baseline beside it.
- Splitting the `roborepo skill` and `roborepo config` ask entries into read and write commands.
  The audit (`permva27`) owns that question.

## Proposed design

```mermaid
flowchart LR
  npm["npm run check:prose<br/>(sandboxed)"] -->|invokes| runner["scripts/test/run-prose-checks.mjs"]
  runner -->|runs| group["run-checks.mjs --group prose"]
  runner -->|runs| rules["render-rules.sh --check"]
  runner -->|runs| audit["skill-audit.mjs --check"]
```

1. **A `prose` group** in `scripts/test/check-groups.json` lists the 17 files above by exact
   name. `run-checks.mjs --group prose` already refuses a group that names a missing file.
2. **A runner script**, `scripts/test/run-prose-checks.mjs`, runs three steps in order, each as a
   child process with the caller's environment:
   - `node scripts/test/run-checks.mjs --group prose`
   - `bash scripts/build/render-rules.sh --check`
   - the skill audit in check mode, as a child `node` process that imports
     `scripts/cli/skill-audit.mjs` and calls `skillAudit(["--check"])`. A child process is needed
     because `skillAudit` calls `process.exit(1)` when the audit is stale. Calling the module
     directly keeps the step inside the sandbox, where the `roborepo` binary is not allowed

   It runs every step even after a failure, prints one `ok:` or `FAIL:` line per step, and exits 1
   when any step failed. This matches how `run-checks.mjs` aggregates failures.
3. **An npm script**, `"check:prose": "node scripts/test/run-prose-checks.mjs"`, in
   `package.json`.
4. **A sandbox-safe temporary file** in `scripts/build/render-rules.sh`: create it with
   `mktemp "${TMPDIR:-/tmp}/render-rules.XXXXXX"` so it lands in the temp folder the sandbox
   allows.
5. **One allow entry for every harness.** Add `["npm","run","check:prose"]` beside
   `["npm","run","check"]` in the `commands.allow` list of `agent-permissions.json`, then
   re-render the generated permission files. The existing `npm run check` entry shows the shape
   each harness receives:

   | Harness | Generated file | Rendered rule |
   | --- | --- | --- |
   | Claude | `generated/claude/settings.json` | `Bash(npm run check:*)` |
   | Codex | `generated/codex/rules/roborepo.rules` | `prefix_rule(pattern=["npm", "run", "check"], decision="allow")` |
   | Gemini | `generated/gemini/policies/generated-permissions.toml` | `commandPrefix = "npm run check"` |

   The entry is explicit because no one has checked, harness by harness, whether the
   `npm run check` rule also covers `npm run check:prose`.
6. **Point agents at it.** Update the "Prose-only edits" bullet in
   `local/skills/roborepo-development/SKILL.md` to name `npm run check:prose` as the baseline
   check for skill, rule, and doc text edits in this repo.

The runner lives under `scripts/test/` beside `run-checks.mjs` because both are development-only
orchestration of the same check files.

## Implementation plan

- [ ] Make `scripts/build/render-rules.sh` create its temporary file under `$TMPDIR`, and confirm
      `bash scripts/build/render-rules.sh --check` passes inside the sandbox.
- [ ] Add the `prose` group to `scripts/test/check-groups.json`.
- [ ] Add `scripts/test/run-prose-checks.mjs` and the `check:prose` npm script.
- [ ] Add `["npm","run","check:prose"]` to `commands.allow` and re-render the permission outputs
      with `roborepo config permissions --render`.
- [ ] Add a check file for the runner and list it in the `ci` group.
- [ ] Update the "Prose-only edits" bullet in the roborepo-development skill.

## Validation

- `npm run check:prose` exits 0 on a clean checkout, run inside Claude's shell sandbox.
- The three generated permission files each contain an allow rule for `npm run check:prose`.
- `git status --short` is empty after the run.
- A new check file, `scripts/test/prose-checks-runner-check.mjs`, proves:
  - the `prose` group in `check-groups.json` names only files that exist;
  - the runner exits 1 and prints a `FAIL:` line when one step fails, and still runs the steps
    after it (the check points the runner at a stub step that exits 1);
  - the runner never passes a write flag to the skill audit.
- `node scripts/test/orphan-test-check.mjs` passes, which proves the new check file is in the `ci`
  group.
- `bash scripts/doctor.sh --quiet` passes, which proves the generated permission files match the
  manifest.

## Risks

- **The `prose` group can drift.** A new check file for skill or rule text does not join the group
  on its own. The roborepo-development skill bullet tells authors to add it.
- **Changing the rules renderer touches every rules render.** The `mktemp` change only moves where
  the temporary file lives; `doctor.sh` re-renders and compares the rules, so a regression shows
  there.

## Documentation impact

- `local/skills/roborepo-development/SKILL.md`: the "Prose-only edits" bullet names
  `npm run check:prose`.
- No user-facing doc changes: the command exists only in the development checkout.
