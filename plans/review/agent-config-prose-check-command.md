---
id: 85symnc6
next_action: Review is complete at the resolved base merge; the human approves the new commit through /plan-review, then merges kirinmurphy/roborepo-alpha#134 and runs /plan-close.
blocked_by: []
depends_on: []
related: ["glaslex3", "permva27", "qvcupvu0"]
reviewed_commit: 6f420d7ffe25c093eb0124d01c9c0df9848c73e5
worktree: agent-config-prose-check-command
---

# Run the Prose Checks as One Command Without a Permission Prompt

## Summary

When an agent changes only skill text, rule text, or docs in this repo, it runs a fixed set of
checks: the skill and response-output check files, the plan-suite check files, the rendered-rules
check, and the skill audit. Agents build that set by hand as a shell loop. In Claude the loop asks
for permission every time it runs, including during `/plan-close`, and part of it fails inside
Claude's sandbox.

This plan turns the set into one named command, `npm run check:prose`, with one allow entry in the
permissions manifest that renders an allow rule for every harness the manifest renders for. The
command changes nothing on disk and passes inside Claude's shell sandbox, so it needs no step
outside it.

## Context

### The loop agents run today

```bash
for f in plan-suite response-output skill; do node scripts/test/run-checks.mjs --filter $f 2>&1 | tail -3; done
roborepo config rules --check 2>&1 | tail -2
roborepo skill audit >/dev/null 2>&1; echo "skill audit exit $?"
```

| Part | Runs in Claude's sandbox | Prompts in Claude | Why |
| --- | --- | --- | --- |
| `run-checks.mjs --filter skill` and `--filter response-output` | Yes, passes | No | Sandboxed shell commands are allowed whatever their shape |
| `run-checks.mjs --filter plan-suite` | Runs, 6 of 7 files fail | No | See "Six plan-suite checks fail in Claude's sandbox" below |
| `roborepo config rules --check` | No | Yes | `roborepo config` is a whole-namespace entry in the ask group `mutate-harness-config` in `manifests/inventory/agent-permissions.json` |
| `roborepo skill audit` | No | Yes | `roborepo skill` is in the same ask group |

Three more facts shape the design:

- **The loop writes a file.** Without `--check`, `roborepo skill audit` rewrites
  `docs/internal/skill-invocation-audit.md` (`scripts/cli/skill-audit.mjs`, where `write` is true
  unless `--check` is passed). A check step should never do that.
- **The rules check fails inside the sandbox.** `scripts/build/render-rules.sh` creates its
  temporary file with a bare `mktemp`, which on macOS ignores `$TMPDIR` and uses the per-user
  folder under `/var/folders/…/T`. The sandbox blocks that folder:

  ```text
  $ bash scripts/build/render-rules.sh --check
  mktemp: mkstemp failed on <per-user-temp>/tmp.XXXXXXXXXX: Operation not permitted
  ```

  `mktemp "${TMPDIR:-/tmp}/render-rules.XXXXXX"` succeeds in the same sandbox. A child `node`
  process that imports `scripts/cli/skill-audit.mjs` and calls `skillAudit(["--check"])` also
  passes there.
- **Six plan-suite checks fail in Claude's sandbox.** `plan-suite-canonical`, `plan-suite`,
  `plan-suite-commands`, `plan-suite-findings`, `plan-suite-repair`, and `plan-suite-report` build
  a fixture repo with `scripts/test/lib/plan-git-fixture.mjs`, whose `roborepo plans init` creates a
  real `repo_plans` worktree in the temp folder. The manifest's write-deny rule `//**/repo_plans/**`
  (the "plans store" entry in `agent-permissions.json`) also applies inside Claude's sandbox, so
  `plans init` fails with `could not create directory of '.git/worktrees/repo_plans'`. These six
  files test CLI behavior and read no skill text; only `plan-suite-skills-check.mjs` reads the
  plan-suite skills, and it passes in the sandbox.

### The prose check files

The `prose` group holds the check files that read skill, rule, or response-output text and pass in
Claude's sandbox. All 11 run in the gate today, through either the `ci` group in
`scripts/test/check-groups.json` or a direct call in `scripts/test/test-cli.sh`.

| Area | Files |
| --- | --- |
| Skills | `config-mutate-skill-characterization-check.mjs`, `plan-suite-skills-check.mjs`, `skill-link-integrity-check.mjs`, `skill-package-boundaries-check.mjs`, `skill-reference-matrix-characterization-check.mjs`, `skill-reference-observer-check.mjs`, `skill-structure-check.mjs`, `skill-trigger-fixtures-check.mjs`, `skill-trigger-fixtures-shipping-check.mjs`, `skill-visibility-count-file-check.mjs` |
| Response output rules | `response-output-rules-check.mjs` |

The six fixture-based plan-suite checks stay out of the group. They still run in `npm test` and
CI, which is where a change to the plan-suite CLI is checked.

## Goals

- One command runs the prose-tier checks and exits nonzero when any of them fails.
- Every harness the manifest renders permissions for runs it without a permission prompt, from one
  allow entry in `manifests/inventory/agent-permissions.json`.
- It passes inside Claude's shell sandbox, so no step has to run outside it.
- The command changes no tracked file.
- The set of check files lives in one place a reviewer can read.

## Non-goals

- Changing the shared Validation Gates rule (`globals/system/rules/shared/08-validation-gates.md`)
  or the `/plan-close` skill. Both ship to every repo, and this command exists only in RoboRepo's
  development checkout (`scripts/test/` is not in `package.json` `files`).
- Picking checks per edited file. The roborepo-development skill's advice to run the checks that
  read the edited file stays; this command is the fixed baseline beside it.
- Splitting the `roborepo skill` and `roborepo config` ask entries into read and write commands.
  The permissions audit (`permva27`) owns that question.
- Making the fixture-based plan-suite checks pass in Claude's sandbox. That means narrowing the
  `repo_plans` write deny or renaming the fixture's store, a permissions decision of its own.
- Running the command outside Claude's sandbox. An allow rule for an unsandboxed command that runs
  code the agent can edit would break the allow-bucket invariant recorded below.

## Proposed design

```mermaid
flowchart LR
  npm["npm run check:prose<br/>(sandboxed)"] -->|invokes| runner["scripts/test/run-prose-checks.mjs"]
  runner -->|runs| group["run-checks.mjs --group prose"]
  runner -->|runs| rules["render-rules.sh --check"]
  runner -->|runs| audit["skillAudit(['--check'])<br/>in a child node process"]
```

1. **A `prose` group** in `scripts/test/check-groups.json` lists the 11 files above by exact name.
   `run-checks.mjs --group prose` already refuses a group that names a missing file.
2. **A runner script**, `scripts/test/run-prose-checks.mjs`, runs three steps in order, each as a
   child process with the caller's environment:
   - `node scripts/test/run-checks.mjs --group prose`
   - `bash scripts/build/render-rules.sh --check`
   - the skill audit in check mode, as a child `node` process that imports
     `scripts/cli/skill-audit.mjs` and calls `skillAudit(["--check"])`. A child process is needed
     because `skillAudit` calls `process.exit(1)` when the audit is stale. Calling the module
     directly keeps the step inside the sandbox, where the `roborepo` binary cannot run.

   It runs every step even after a failure, prints one `ok:` or `FAIL:` line per step, and exits 1
   when any step failed, as `run-checks.mjs` aggregates failures. The runner exports the step list
   and a function that runs a given list, so its check can pass stub steps; running the file
   directly runs the real list.
3. **An npm script**, `"check:prose": "node scripts/test/run-prose-checks.mjs"`, in
   `package.json`.
4. **A sandbox-safe temporary file** in `scripts/build/render-rules.sh`: create it with
   `mktemp "${TMPDIR:-/tmp}/render-rules.XXXXXX"`.
5. **One allow entry for every harness.** Add `["npm","run","check:prose"]` beside
   `["npm","run","check"]` in the `commands.allow` list of `agent-permissions.json`, then
   re-render the generated permission files with `roborepo config permissions --render`, which
   runs `scripts/build/render-agent-permissions.mjs`. The existing `npm run check` entry shows the
   shape each harness receives:

   | Harness | Generated file | Rendered rule for `npm run check` |
   | --- | --- | --- |
   | Claude | `generated/claude/settings.json` | `Bash(npm run check:*)` |
   | Codex | `generated/codex/rules/roborepo.rules` | `prefix_rule(pattern=["npm", "run", "check"], decision="allow")` |
   | Gemini | `generated/gemini/policies/generated-permissions.toml` | `commandPrefix = "npm run check"` |

   The entry is explicit because the `npm run check` rules may not cover `npm run check:prose`:
   Codex's rule matches whole argument tokens, and `check:prose` is a different token than
   `check`. The other two harnesses have not been checked.

   Gemini is being retired in the open pull request "Retire the Gemini CLI provider"
   (kirinmurphy/roborepo-alpha#132). Whichever lands second re-renders the permission files; the
   manifest entry is the same either way.

   In Claude with the sandbox on, a sandboxed command already runs without a prompt unless an ask
   or deny rule names it. The allow rule covers Claude sessions with the sandbox off and the other
   harnesses.

   The entry keeps the allow-bucket invariant from the sandbox security work (`qvcupvu0`, landed):
   an allowed command is read only or guarded, and any mutating command that runs outside the
   sandbox has no allow rule. `npm run check:prose` writes only temporary files and runs inside
   the sandbox, as `npm run check` does.
6. **Point agents at it.** Update the "Prose-only edits" bullet in
   `local/skills/roborepo-development/SKILL.md` to name `npm run check:prose` as the baseline check
   for skill, rule, and doc text edits in this repo, and to say a new check file that reads skill
   or rule text and passes in the sandbox joins the `prose` group.

The runner lives under `scripts/test/` beside `run-checks.mjs` because both are development-only
orchestration of the same check files.

## Implementation plan

- [x] Make `scripts/build/render-rules.sh` create its temporary file under `$TMPDIR`, and confirm
      `bash scripts/build/render-rules.sh --check` passes inside Claude's sandbox.
- [x] Add the 11-file `prose` group to `scripts/test/check-groups.json`.
- [x] Add `scripts/test/run-prose-checks.mjs` with its exported step list and step runner, and the
      `check:prose` npm script.
- [x] Add `run-prose-checks.mjs` to `EXEMPT` in `scripts/test/orphan-test-check.mjs`, with a reason
      like the one for `run-checks.mjs`. The orphan check scans every `.mjs` under `scripts/test/`,
      and no gate runner names this one.
- [x] Add `scripts/test/prose-checks-runner-check.mjs` and list it in the `ci` group.
- [x] Add `["npm","run","check:prose"]` to `commands.allow` and re-render the permission outputs
      with `roborepo config permissions --render`.
- [x] Update the "Prose-only edits" bullet in the roborepo-development skill.

## Validation

- `npm run check:prose` exits 0 on a clean checkout, run inside Claude's shell sandbox.
- Each generated permission file for a harness the manifest renders contains an allow rule for
  `npm run check:prose`.
- `git status --short` shows no change after the run.
- `scripts/test/prose-checks-runner-check.mjs` proves:
  - the `prose` group in `check-groups.json` names only files that exist;
  - the runner exits 1 and prints a `FAIL:` line when one stub step exits 1, and still runs the
    stub steps after it;
  - the real step list passes `--check` to the skill audit and never `--write`.
- `node scripts/test/orphan-test-check.mjs` passes, which proves the new check file is in the `ci`
  group and the runner is exempt.
- `bash scripts/doctor.sh --quiet` passes, which proves the generated permission files and rendered
  rules match their sources.

## Risks

- **The `prose` group can drift.** A new check file for skill or rule text does not join the group
  on its own. The roborepo-development skill bullet tells authors to add it.
- **Plan-suite prose edits get less coverage from the baseline.** The six fixture-based plan-suite
  checks are not in the group, so a plan-suite skill edit that breaks one shows up in `npm test` or
  CI, not in `check:prose`. None of the six reads skill text today.
- **Changing the rules renderer touches every rules render.** The `mktemp` change only moves where
  the temporary file lives; `doctor.sh` re-renders and compares the rules, so a regression shows
  there.

## Related plans

| Plan | Relationship |
| --- | --- |
| Run the CI Gate in Parallel Without Dropping a Test (`glaslex3`, backlog) | Also edits `run-checks.mjs` and `check-groups.json`: it adds `--jobs` and a `cli` group that replaces the direct `node …-check.mjs` calls in `test-cli.sh`. No conflict: a file may sit in both the `prose` group and a gate group. Whichever lands second rebases its `check-groups.json` edit. |
| Audit Global Agent Permissions Management (`permva27`, backlog) | Owns splitting the `roborepo skill` and `roborepo config` ask entries. If it makes `skill audit --check` and `config rules --check` allowed and sandbox-safe, the runner's steps could call them directly; this plan does not wait for it. |
| Stop agents from approving their own way out of the sandbox (`qvcupvu0`, review, code landed) | Records the allow-bucket invariant this plan's allow entry keeps. |

## Documentation impact

- `local/skills/roborepo-development/SKILL.md`: the "Prose-only edits" bullet names
  `npm run check:prose` and the `prose` group.
- No user-facing doc changes: the command exists only in the development checkout.

## Not tested

- [x] `npm run check:prose` exits 0 inside Claude's shell sandbox and leaves `git status --short`
      unchanged. — Verified by agent 2026-12-06 at 9c5801bf: `npm run check:prose` in the Claude
      sandbox → "prose checks: 3/3 passed"; `git status --short` showed the same file list before
      and after the run.
- [x] Codex allows `npm run check:prose` without a prompt. — Verified by agent 2026-12-06 at
      9c5801bf: `codex execpolicy check --rules generated/codex/rules/roborepo.rules npm run
      check:prose` → `"decision":"allow"`, matched prefix `["npm","run","check:prose"]`.
- [x] Gemini runs `npm run check:prose` without a prompt: in a Gemini CLI session in this repo with
      the rendered policy installed, ask it to run `npm run check:prose`; expect it to run with no
      approval request. The rendered rule (`commandPrefix = "npm run check:prose"`, allow) is
      confirmed by `agent-permission-defaults-check.mjs`. Needs a person: the Gemini CLI is not
      installed on this machine, a third-party system the agent cannot reach. — Dropped by the user
      2026-12-06: answered "Drop it" when asked to settle this check (Gemini is being retired in
      kirinmurphy/roborepo-alpha#132 and the rendered rule is test-covered).

## Decision Log

- **Runner exposes `PROSE_STEPS` and `runSteps(steps, { log, logError })`.** Alternatives: a
  `--steps` CLI flag for stubs, or testing only through a subprocess. Injected loggers let the
  check assert the exact `ok:`/`FAIL:` lines without parsing child output, and no test-only flag
  reaches the command line.
- **The skill audit step runs `node --input-type=module -e` importing `scripts/cli/skill-audit.mjs`.**
  Alternative: a small child script file under `scripts/test/`. The inline form adds no second
  file the orphan check must exempt, and the check asserts its `["--check"]` argument directly.
- **No doc beyond the roborepo-development skill changed.** `git grep` finds no doc under `docs/`
  that describes check groups or `run-checks.mjs` groups.
- **The manual Gemini prompt check was dropped (user decision, 2026-12-06).** Alternative: run it
  in a Gemini CLI session. The CLI is not installed here, Gemini is being retired in
  kirinmurphy/roborepo-alpha#132, and `agent-permission-defaults-check.mjs` already asserts the
  rendered Gemini allow rule.
- **Base merge conflict on the Gemini permission file resolved by keeping main's deletion (2026-12-06).**
  Main retired Gemini (kirinmurphy/roborepo-alpha#132) and deleted
  `generated/gemini/policies/generated-permissions.toml`; this branch had added the
  `check:prose` rule to it. With Gemini gone the rule has no file to live in; the manifest entry
  still renders for Claude and Codex.

## Review

### Verification

- Validation: clean on pass 1 at 9c5801bf (fresh-context subagent). Its one `note`, a long line in
  the roborepo-development skill bullet, was rewrapped in 51326ea1; `npm run check:prose` passed
  again at that commit.
- Review 2026-12-06: base `main` already merged (sync-base `up-to-date` at 6f420d7f).
- CI green at 53b4f7f6 (kirinmurphy/roborepo-alpha#134: check ubuntu-latest, check macos-latest,
  windows-installer).
- `npm run check:prose` passed (3/3) in Claude's sandbox at 53b4f7f6; `git status --short` empty
  before and after.
- `node scripts/test/prose-checks-runner-check.mjs` and `node scripts/test/orphan-test-check.mjs`
  passed at 53b4f7f6.
- Allow rule for `npm run check:prose` present in the Claude, Codex, and Gemini generated
  permission files at 53b4f7f6.
- Validator pass at 53b4f7f6 (fresh-context subagent, implementation-review): clean, including the
  shared `isMainModule` guard (runs when invoked directly, runs nothing when imported).
- Approval answer: the user chose "Approve 53b4f7f6" in this review session on 2026-12-06.
- Base sync 2026-12-06: clean merge of main 0911860e at 68ffb302987966d4786f06eff3a753f44e8bc4a2
  (approval stays fresh, no overlap paths); `npm run check:prose`,
  `prose-checks-runner-check.mjs`, and `orphan-test-check.mjs` passed there; CI green at
  68ffb302987966d4786f06eff3a753f44e8bc4a2 (check ubuntu-latest, check macos-latest,
  windows-installer).
- Base sync 2026-12-06: merge of main 265a286e (Gemini retirement) at
  bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e needed one hand resolution: modify/delete conflict on
  `generated/gemini/policies/generated-permissions.toml`, resolved by deleting it (identical to main
  for that path). Scoped review of that path: no findings.
- At bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e: `render-agent-permissions.mjs --check`,
  `npm run check:prose` (3/3), `prose-checks-runner-check.mjs`, `orphan-test-check.mjs`, and
  `agent-permission-defaults-check.mjs` (Claude and Codex) passed. CI green at
  bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e (check ubuntu-latest, check macos-latest,
  windows-installer).
- Merged tip 781f533ff3934b83d3fbcfd304798340662cbfe7 (clean merge of main 4b2b5250; approval stays
  fresh, no authored commits): `npm run check:prose` (3/3), `prose-checks-runner-check.mjs`,
  `orphan-test-check.mjs`, and `render-agent-permissions.mjs --check` passed. CI green at
  781f533ff3934b83d3fbcfd304798340662cbfe7 (kirinmurphy/roborepo-alpha#134: check ubuntu-latest,
  check macos-latest, windows-installer).

### Result
- Status: complete
- Reviewed implementation commit: bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e
- Base commit: 265a286e52a48bfe8a7f6a4c56b3f1206665d53a

### Approval
- Decision: approved
- Reviewed implementation commit: bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e
- Confirmed by: human

## Completion summary

`npm run check:prose` is the one command for the prose-tier checks in this repo. It runs the
11-file `prose` group, the rendered-rules check, and the skill audit in check mode; it passes in
Claude's shell sandbox, changes no tracked file, and has an allow rule for Claude and Codex from one
manifest entry. The roborepo-development skill names it as the baseline for prose-only edits.
Landed in main through kirinmurphy/roborepo-alpha#134.

## Verification

- Landed: main 2325dd339f1486b533620516052ee9f2bf77649d (merge of kirinmurphy/roborepo-alpha#134,
  head 781f533ff3934b83d3fbcfd304798340662cbfe7); its tree is identical to the PR head.
- Absorbing commit: 2325dd339f1486b533620516052ee9f2bf77649d
- Approved commit: bf1aa7f0c60eaae6b6d3133ce4a2f0457eb9ae5e (human); approval fresh at the merged
  tip, no authored commits after it.
- Gate: PR CI green at 781f533ff3934b83d3fbcfd304798340662cbfe7 (check ubuntu-latest, check
  macos-latest, windows-installer). The main push run for 2325dd33 was cancelled, not failed; the
  PR run covers the identical tree.
- Focused checks on main at 2325dd33, 2026-12-07: `npm run check:prose` (3/3 passed),
  `node scripts/test/prose-checks-runner-check.mjs`, `node scripts/test/orphan-test-check.mjs`,
  and `node scripts/build/render-agent-permissions.mjs --check` passed; `git status --short` empty
  after the run.
- Claims checked against main: `mktemp "${TMPDIR:-/tmp}/render-rules.XXXXXX"` in
  `render-rules.sh`; 11-file `prose` group; runner check in the `ci` group; runner exempt in the
  orphan check; `check:prose` npm script; allow rules in `generated/claude/settings.json` and
  `generated/codex/rules/roborepo.rules`; the skill audit step passes `--check`, never `--write`.
- Docs of record: the "Prose-only edits" bullet in `local/skills/roborepo-development/SKILL.md`
  matches the landed command.
- Implementation review at close: no findings.
- Not verified: the Gemini prompt check, dropped by the user on 2026-12-06 (Gemini retired in
  kirinmurphy/roborepo-alpha#132).
