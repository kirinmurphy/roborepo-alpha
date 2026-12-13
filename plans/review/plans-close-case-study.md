---
id: r39y8kgu
next_action: The owner approves the case study folder onboarding at its reviewed commit in /plan-review, merges PR 162, then runs /plan-close.
blocked_by: []
depends_on: []
related: [gdmeoy8y, 1byrqfpb, kqgr1d65, d9ywaa8d, iz3vuxyi, 0jped168]
reviewed_commit: cf056c393c2ab5ead0fb6f8f75a3ca0792f1ccce
worktree: case-study-folder-onboarding
case_study: write
---

# Closing a plan writes its case study to a folder you chose once

## Summary

When a user has the case-study skill turned on, `/plan-close` ends by writing a case study about
the main design decision of each plan that `/plan-promote` marked `case_study: write`. It saves the case study into a folder the user set up
once, then reports where it went. A new `roborepo case-study` command stores that folder per user,
with an optional per-repo override. The folder is asked for when the user turns the case-study package on, in the portal or the
CLI, so setting it is part of opting in rather than a step of any plan's close. The case study is drafted and revised in a scratch folder,
then `roborepo case-study save` copies the finished file into the destination: one new file, and no
access to anything else in that repo. In Claude the save raises no permission prompt. In Codex,
whose sandbox also confines pre-approved commands, the report gives the user the one save command to
run. The step never blocks or undoes a close, and it never commits in the destination repo.

## Completion summary

Closed 2026-12-13. `/plan-close` now ends by writing a case study for a plan marked `case_study: write`, when the session lists the `case-study` skill. It drafts in scratch and saves through `roborepo case-study save` into a folder the user sets once. Turning the case-study package on asks for that folder, in the portal through a folder picker and in an interactive `roborepo package enable`. The first part merged in PR 154 and the onboarding in PR 162 (merge commit a77d78e2). Closing this plan wrote its own case study into the owner's notes folder with no permission prompt. The Codex save path was not exercised live, and was dropped by the owner's decision (see Decision Log).

## Context

A case study is a long-form article about one design decision: the problem, what it forced, how it
was built, what it still lacks, and the alternatives. The `case-study` skill
(`globals/packages/case-study-pack/skills/case-study/SKILL.md`, package `case-study-pack`,
optional) writes one on request.

Today a case study about delivered work needs a person three times. They ask for it, they name the
destination folder each time, and they approve the write, because the destination is usually
another repo and writing outside the working folder prompts. The owner keeps case studies in a
separate notes repo, one folder per source repo. The goal is fewer steps that need a person,
without weakening the sandbox or validation.

| Term | Meaning |
| --- | --- |
| Destination | The folder a repo's case studies are saved in, usually inside another repo |
| Scratch folder | A temporary folder printed by `roborepo scratch <name>`, under `~/.roborepo/scratch/`, removed 14 days after its last change |
| Ledger | `~/.roborepo/case-study/written.json`, the list of plans whose case study was saved |
| State root | The folder RoboRepo keeps its own state in, `~/.roborepo` unless `ROBOREPO_STATE_ROOT` moves it |
| Helper | A subagent with a fresh context that writes the case study; the closing agent itself where the harness has no subagents |

## Goals

- A plan marked `case_study: write` and closed in a session where `case-study` is listed gets a case study, with no request.
- The destination folder is set once per user, and per repo only where the default does not fit.
- Turning the case-study package on asks for that folder, in the portal and in an interactive
  `roborepo package enable`, so a new user never meets the setting first as a refusal at `/plan-close`.
- Saving touches only the one new file and does not widen any harness's sandbox.
- In Claude, saving raises no permission prompt. In Codex, it takes the user one pasted command.
- A missing setting, a skipped plan, or a failed write leaves the close intact and is reported in
  one line.

## Non-goals

- Committing or pushing in the destination repo.
- Reading the destination repo: its tag lists, term blacklist, and checks are the owner's to apply
  when they commit the article.
- Granting Codex write access to the destination.
- Writing case studies for plans closed before this ships. A sibling effort is writing that
  backlog by hand.
- Changing the case-study skill's article rules (arc, voice, validator loop).
- A portal page for the setting. The folder is asked for in a dialog when the package turns on,
  and changed later from the package's row; per-repo overrides stay CLI-only.
- A general setup framework for every package. `github-agent-identity` also needs a setup step
  (`roborepo git github setup`), but its token flow does not fit a one-field dialog.

## Current state

| Piece | Today |
| --- | --- |
| `/plan-close` (`globals/packages/plan-suite/skills/plan-close/SKILL.md`) | Before this plan, ten steps. Step 8 commits completion; step 9 runs `roborepo delivery wrap-up`, which stops servers and removes the worktree and branches; step 10 names dependent follow-up plans. An already-closed retry resumes step 9, then step 10. Paired Skills lists four `requires` rows and no `recommends` row. |
| Skill availability | `globals/system/rules/shared/05-skill-loading.md`: a paired-skill row whose `Load when` condition does not match does nothing, silently. One whose condition matches but whose skill the session does not list is named once in the final report. plan-close's own sentence under its Paired Skills table omits the condition: it names every unlisted `recommends` skill. |
| Package relationships | `roborepo skill audit` warns when a Paired Skills row names a package the manifest neither requires nor recommends. `plan-suite` recommends nothing, which `scripts/test/plan-suite-skills-check.mjs` and `scripts/test/package-relationships-check.mjs` assert. A recommendation is offered when the package is turned on and never enabled for the user. |
| User-level state | Files under `~/.roborepo/<area>/`. No case-study settings exist. |
| Per-repo plan config | `plans/plans-config.json` on the `repo-plans` branch. It is pushed and shared with everyone who clones the repo, so a personal home path does not belong in it. |
| Repo name and id | `roborepo plans validate --json` reports `repository.name` and `repository.repositoryId` (here `roborepo` and `git:github.com/kirinmurphy/roborepo-alpha`). |
| Plan frontmatter | `parseFrontmatter` in `modules/plan-suite/index.mjs` accepts any `key: value` line, reports no finding for an unknown key, and `plans save` commits the Markdown as written. |
| Claude sandbox | `scripts/harnesses/claude/sandbox-settings.mjs` confines Bash writes to the working folder and a few temporary paths. Commands that must write elsewhere are listed in `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`. A `roborepo` subcommand on neither that list nor an ask rule runs sandboxed without a prompt, so its write to `~/.roborepo` fails. |
| Codex sandbox | Under the `managed-workspace` profile, an allowed command, and a rerun with `require_escalated`, still runs inside the profile (measured with Codex 0.174.0; `scripts/harnesses/codex/delivery-grants.mjs`). `roborepo plans save` works there only because its exact paths are granted as writable. |
| Guarded commands | `local/skills/roborepo-development/SKILL.md`, "Letting agents run an action without approval", is the pattern to follow. `scripts/test/agent-permission-defaults-check.mjs` fails when an allowed command runs outside the sandbox without belonging to a reviewed behavior. |
| Reading an agent's file outside the sandbox | `readBodyFile` in `scripts/cli/delivery.mjs` (for `delivery pr-body`) accepts only a regular file inside a temp or scratch folder, refuses credential paths and a link that leads outside those folders, and ignores environment variables that would move those folders. |
| CLI commands | One `<name>.command.json` per command under `manifests/platform/cli/command-definitions/<group>/`, plus a `namespace.json` for a group, as `delivery/` has. |
| Turning a package on | The portal's `handleToggle` (`portal/config/app.js`) and the CLI's `offerRecommendations` (`scripts/cli/packages.mjs`) both run a step after an enable: they offer the packages it recommends, the portal in a dialog (`createRecommendationsDialog` in `portal/config/panels.js`) and the CLI with a yes/no prompt in an interactive terminal only. A package can also turn on from inside that dialog, through `POST /api/config/packages/bulk` (the Plans onboarding banner), or through `roborepo add`. No package asks for a setting when it turns on. |

## Proposed design

### Flow

```mermaid
flowchart TD
  A[Close committed, wrap-up and follow-up handoff done] --> B{case-study listed in session?}
  B -- no --> Z[Step ends silently]
  B -- yes --> C{plan has case_study: write?}
  C -- no --> Y[One line: not marked, and how to mark it]
  C -- yes --> E{roborepo case-study where resolves a folder?}
  E -- no --> W[One line: how to set the folder]
  E -- yes --> F{already saved for this plan id?}
  F -- yes --> V[One line: path of the existing case study]
  F -- no --> K{finished draft already in scratch?}
  K -- yes --> H
  K -- no --> G[Helper writes and revises the case study in a scratch folder]
  G -- still failing at the 10-pass cap --> Q[Report gives the draft's path and what remained]
  G -- clean --> H{roborepo case-study save copies it in?}
  H -- yes --> I[Final report names the saved path]
  H -- sandbox refuses, as in Codex --> T[Report gives the save command to run in a terminal]
  H -- other refusal --> U[One line: the reason and the draft's path]
```

### Decisions

| Decision | Choice |
| --- | --- |
| Where the step runs | The last step of `/plan-close`, after the follow-up handoff: step 12. The close is already committed and the worktree removed. The helper reads the landed code at the absorbing commit recorded in the plan's `## Verification` (`git show <commit>:<path>`), so it works whichever branch the primary checkout is on, and reads the plan with `roborepo plans show`. |
| Failure | Never blocks, never undoes the close. Any failure is one line in the final report with the reason. |
| "Skill turned on" | A `recommends` row for `case-study` in plan-close's Paired Skills, whose `Load when` is "The session lists `case-study`, at `### 12. Write the case study`". A session without the skill does not match the condition, so the shared skill-loading rule already skips it silently. plan-close's own sentence about `recommends` rows is reworded to match that rule. |
| Package manifest | `plan-suite` lists `case-study-pack` under `recommends`, which the row requires. Turning on the plan suite then offers the case-study skill; it is never turned on for the user. |
| Setting scope | Per user, in `~/.roborepo/case-study/settings.json`: a default `destination` with a `{repo}` placeholder, plus `repos.<repositoryId>` overrides for `destination` and `anonymize`. |
| `{repo}` | The repository name that `roborepo plans validate --json` reports. Folders that don't match (the owner's `pretty_good_universe`, `visa_planner`) use an override. |
| Nothing configured | Skip, and name the `/case-study` row on the portal's Agents page and the exact `roborepo case-study config` command. Never guess a path. |
| Onboarding | Turning `case-study-pack` on, while no default destination is set, asks for one. The package describes the setup in its `package.config.json` (`setup`: `kind: "folder"`, `setting: "case-study.destination"`, `label`, `reason`, `example`, `suffix: "{repo}"`, `command`), so the terminal, the portal, and the engine read only those fields and know no package. The one piece of code is the setting: the case-study module registers how `case-study.destination` is read, checked, and stored, in the settings registry in `scripts/cli/package-setup.mjs`. The validator accepts a `setup` only from a built-in package and only naming a registered setting. `enablePackage` returns a `setup` list naming each newly enabled package whose setup is not done; `mutatePackage` (`scripts/cli/config-mutate.mjs`) and `applyBulkPackageChange` (`scripts/cli/config-bulk.mjs`) pass it on in the `/api/config/packages` and `/bulk` responses, as they pass on `recommendations`. The engine itself never prompts. |
| Onboarding in the portal | A dialog with the reason it is asked, the shared `<folder-picker>`, Save and Skip. Like every folder picker in the portal, it opens the operating system's own folder window as the dialog asks for a folder, showing the chosen folder with Choose Another Folder…, and browses in the page only where the window can't open or has failed. The person picks the folder that holds the case studies; the dialog shows the value Save stores, that folder with the setup's `suffix` (`/{repo}`) added, and Save sends `{ packageId, value }` to `POST /api/config/packages/setup`, which saves through the package's setting (`setDefaultDestination`, below); its error shows in the dialog. The package row shows the folder and a Change action, which opens the same dialog with the picker at the folder above `{repo}` in the current value. The terminal prompt stays a typed path. The dialog opens after any portal enable whose response lists the setup: the package's own switch, a switch in the recommendations dialog, and a section's Select All. A switch in the recommendations dialog keeps its response's `setup`, and the folder dialog opens when the recommendations dialog closes. |
| Onboarding in the CLI | `enablePackageCommand` (`scripts/cli/packages.mjs`) gathers `setup` from the first enable and from each recommendation the user accepts (`offerRecommendations` merges it with the outcomes), because the plan suite recommends `case-study-pack`. After the offer it asks, once per setup, `Case study folder (blank to skip):` in an interactive terminal, reasks on a refused path, and saves through `setDefaultDestination`. A pipe, a script, or an agent asks nothing and prints the `roborepo case-study config` command. `--dry-run` enables nothing, so it neither asks nor prints. The first-run wizard (`scripts/cli/presets.mjs`) prints the same command on its own line, after any `recommended (not enabled)` line, when the run turned `case-study-pack` on and no default folder is set. `roborepo add` and the portal's install-then-turn-on path enable only added packages, which cannot declare a setup, so they need nothing. |
| `setDefaultDestination` | One function in `modules/case-study/` that both onboarding paths call. It runs `destinationProblem` (absolute or `~/`), then requires the folder above the first `{repo}` segment to exist (for `~/notes/posts/{repo}`, `~/notes/posts`), or, with no `{repo}`, the folder's parent; then `updateSettings`. A value without `{repo}` is allowed and puts every repo's case studies in one folder. |
| Skip | The package stays on with no folder. The next enable asks again while no default is set. `/plan-close` step 12 keeps its one line, which now names both the `/case-study` row and the `config` command. |
| Agent access | An agent's own route is unchanged: `case-study config`, which asks. The portal route adds a second way in, at the same trust level as the portal's other config writes: it has the same origin and token check as `/api/config/permissions`, which already changes what agents may run. |
| Anonymize | Per-repo `anonymize`, default `true`. The skill's per-article question is answered from this value, so the step asks nothing. |
| Topic | The plan's main design decision, read from its Decision Log and design. One plan gives one article; the skill's candidate-list and split questions are not asked. |
| Write path | The helper works on `draft.md` in `roborepo scratch case-study-<plan id>` through every validator pass, renames it to `case-study.md` once a pass is clean, then runs `roborepo case-study save` once. Only that command writes into the destination. |
| Validator still finding problems at its 10-pass cap | Not saved. The report gives the draft's path and what remained. |
| Codex | `save` fails on the sandbox's refusal and prints the command for the user to run in a terminal, which the report passes on. No folder is granted. |
| Place in the final report | The saved path, or the one-line reason there is none, goes under Record. The command a Codex user runs goes under Next step, after the prompts `roborepo plans report` prints, labelled "Save the case study". It is not under Needs you, which holds only what stops closure or a follow-up. |
| Commit | None. The file is left uncommitted in the destination repo. |
| Which plans | Only plans whose frontmatter has `case_study: write`. `/plan-promote` sets `write` or `skip` when the session lists `case-study` and shows it under Confirm or update; no line means none. The plan validator reports any other value. |
| Retries | The already-closed retry path continues to this step too. The ledger stops a second article for a saved plan, and a finished `case-study.md` still in scratch is saved rather than written again. |
| Cost | A fresh-context helper writes the case study, because its validator loop runs up to 10 passes. The helper returns only the outcome, not each pass's report. |

### The `roborepo case-study` command

```text
roborepo case-study config --destination <path-with-{repo}>            set the default
roborepo case-study config --repo <repositoryId> --destination <path>  set one repo's folder
roborepo case-study config --repo <repositoryId> --anonymize <true|false>
roborepo case-study where [<plan id>] [--json]                         resolve for the current repo
roborepo case-study save <plan id> <draft.md> [--json]                 copy into the folder
```

`settings.json`:

```json
{
  "schemaVersion": 1,
  "destination": "~/notes/content/posts/{repo}",
  "repos": {
    "git:github.com/<owner>/<repo>": { "destination": "~/notes/content/posts/<folder>", "anonymize": false }
  }
}
```

`where` resolves the folder and the `anonymize` value from settings and the current repo, and prints
the repo's id for use with `config --repo`. Given a plan id, it also reports the saved path when the
ledger holds that plan. It only reads, so it stays sandboxed.

`save` runs outside Claude's sandbox without a prompt, so it checks everything it acts on:

| Input | Rule |
| --- | --- |
| Destination | Resolved from settings and the current repo. It takes no target path, so an agent cannot aim it elsewhere |
| State root | Refuses when the environment points it anywhere but the account's own `~/.roborepo`. Otherwise an agent could supply its own settings file, and so its own destination |
| Draft | A regular file inside the scratch store whose resolved path ends in `.md`, read with the guard `delivery pr-body` uses but with scratch as the only accepted root, not the system temp folders. Without this, `save` would copy any file on the machine, credentials included |
| Plan id | Must have the plan id format and not be in the ledger |
| Folder | Created when its parent exists; refused otherwise |
| Filename | From the draft's `title` frontmatter or H1, kebab-cased and shortened as the case-study skill specifies. Created exclusively, so an existing file or link is never overwritten or followed |

It writes the article, then records `{ planId, repositoryId, path, savedAt }` in the ledger. If the
ledger write fails, it removes the article it just created, so a retry starts clean. When the
operating system refuses the write, it exits non-zero and prints the same command, with absolute
paths and the repo folder to run it from, for the user's terminal.

Permissions:

| Subcommand | Claude sandbox | Rule |
| --- | --- | --- |
| `where` | Inside | Allowed, in the read-only "Inspect roborepo state" behavior |
| `save` | Outside (`ROBOREPO_UNSANDBOXED_SUBCOMMANDS`) | Allowed, in a new guarded behavior `save-case-study` |
| `config` | Outside (`ROBOREPO_UNSANDBOXED_SUBCOMMANDS`) | Asks, in `mutate-harness-config`: it decides where `save` may write |

### Placement in code

| Code | Owns |
| --- | --- |
| `modules/case-study/` | Settings read and write, destination resolution, filename, save, ledger. `destinationSetting` registers `case-study.destination` for the package setup. Each function takes the state root as a parameter, as `modules/retention/` does |
| `scripts/cli/case-study.mjs` | Argument parsing, the state-root check, reading the draft, output, and exit codes |
| A shared file beside `scripts/cli/delivery.mjs` | The guarded file reader, moved out of `delivery.mjs` now that a second command needs it. It takes the accepted roots and a label for its messages, so `pr-body` keeps its behavior and wording |
| `manifests/platform/cli/command-definitions/case-study/` | A `namespace.json` and three command definitions (`config`, `where`, `save`) |
| `globals/packages/plan-suite/` | plan-close's last step, its `recommends` row, the retry path, and the manifest's `recommends` entry |
| `globals/packages/case-study-pack/skills/case-study/SKILL.md` | A short "Called from `/plan-close`" section: topic from the plan, anonymization from `where`, draft in scratch, save through the command, no questions, no reads in the destination repo, and only the outcome returned |
| `globals/packages/case-study-pack/package.config.json` | The `setup` description (kind, setting, wording, suffix, command), and the package validator accepting a `setup` field |
| `scripts/cli/packages.mjs` | `enablePackage`'s `setup` list, from each newly enabled package's declaration and whether its setup is done (its setting has a value: for `case-study.destination`, a default destination exists); the prompt in `enablePackageCommand` |
| `scripts/cli/config-mutate.mjs`, `scripts/cli/config-bulk.mjs` | Passing `setup` on to the portal's enable responses |
| `scripts/cli/presets.mjs` | The wizard's own `config` command line, after `printRecommendationsStillOff` |
| `scripts/cli/portal-routes-package-setup.mjs` | `POST /api/config/packages/setup`, for any package's setup |
| `portal/shared/folder-picker.js` | `choose(start)`: the system's folder window first for every picker, browsing in the page as the fallback |
| `portal/config/` | The folder dialog, opening it after an enable that lists the setup, and the package row's folder and Change action |

### Related plans

None of these is a dependency. Whichever lands second rebases.

| Plan | State | Relationship |
| --- | --- | --- |
| Checks That Run After a Plan Merges (`gdmeoy8y`) | ready | Reorders and renumbers plan-close's steps, with cleanup still after the close. This step stays last, after the follow-up handoff, whatever its number |
| Move Repeated Agent Steps into Commands (`1byrqfpb`) | review | Edits `agent-permissions.json`, the generated permission files, and `agent-permission-defaults-check.mjs`, and narrows `mutate-harness-config` to writing verbs. `case-study config` is one |
| A plan's filename can be changed with one command (`iz3vuxyi`) | backlog | Edits the same retry section of plan-close, for renamed plans |
| A current server is running whenever a plan is ready to review (`kqgr1d65`) | backlog | No change to plan-close. Its description of step 9 predates the wrap-up command and needs a refresh when it is promoted |
| Live Evals for Skill Routing and Plan Closing (`0jped168`) | backlog | Its plan-close fixtures turn on a named set of packages without `case-study-pack`, so this step ends silently there |
| Approval Survives Clean Merges of the Base Branch (`d9ywaa8d`) | completed | Landed in plan-close step 6. No overlap |

## Implementation plan

- [x] Move the guarded file reader out of `scripts/cli/delivery.mjs` into a shared file, with no change to what `delivery pr-body` accepts or prints. Update the imports of `readBodyFile`, `scratchBodyRoots`, and `isBodyLocation` in `scripts/cli/scratch.mjs`, `scripts/test/delivery-operations-check.mjs`, and `scripts/test/scratch-command-check.mjs`.
- [x] Add `modules/case-study/` (settings, resolve, filename, save, ledger), `scripts/cli/case-study.mjs`, and the `case-study/` namespace and three command definitions.
- [x] Add `scripts/test/case-study-command-check.mjs` and register it in `scripts/test/test-cli.sh`.
- [x] Add `case-study save` and `case-study config` to `ROBOREPO_UNSANDBOXED_SUBCOMMANDS`, each with its reason; add the three permission rules to `manifests/inventory/agent-permissions.json`; in `scripts/test/agent-permission-defaults-check.mjs`, add `save-case-study` to the guarded behaviors and assert each of the three rules in the Claude and Codex renderings; re-render with `node scripts/build/render-agent-permissions.mjs`.
- [x] Add the last step, the `recommends` row, the retry continuation, and the Final Report placement to plan-close `SKILL.md`, and reword its sentence about unlisted `recommends` skills; add `case-study-pack` to `recommends` in `globals/packages/plan-suite/package.config.json`; update the step order and "recommends nothing" assertions in `scripts/test/plan-suite-skills-check.mjs`, and make `scripts/test/package-relationships-check.mjs` expect `case-study-pack` as the plan suite's one recommendation.
- [x] Add the "Called from `/plan-close`" section to the case-study skill.
- [x] Document `case_study` in plan-write's `references/plan-schema.md`, and add a check that a plan carrying it validates with no finding and keeps the line through `plans save`.
- [x] Update the docs listed under Documentation impact.
- [x] Make case studies opt-in per plan: `/plan-promote` sets `case_study: write` or `skip` and reports it under Confirm or update; `/plan-close` writes only for `write`; the plan validator reports another value (`INVALID_CASE_STUDY`); the schema, guide, CLI reference, package description, and the plan store and plan suite skill checks follow.
- [x] Add a `setup` field to the package schema and validator, accepting only implemented setup ids; declare `"setup": "case-study-folder"` on `case-study-pack`; return a `setup` list from `enablePackage` and pass it through `mutatePackage` and `applyBulkPackageChange` to the `/api/config/packages` and `/bulk` responses. (Superseded by the manifest-described setup below.)
- [x] Add `setDefaultDestination` to `modules/case-study/`, with checks that a folder whose parent is missing, or a relative path, is refused and writes nothing.
- [x] Ask for the folder in `enablePackageCommand` in an interactive terminal, including when `case-study-pack` turned on as an accepted recommendation; print the `config` command instead when not interactive, and on its own line in the first-run wizard.
- [x] Add `GET`/`POST /api/case-study/settings`, the portal folder dialog after an enable that lists the setup (including from the recommendations dialog and a bulk enable), and the package row's folder and Change action; the dialog also opens after the recommendations dialog when a switch there turned `case-study-pack` on. (The route was replaced by `POST /api/config/packages/setup` below.)
- [x] Make `case-study where`'s missing-folder reason, and `/plan-close` step 12's line, name the package row as well as the `config` command.
- [x] Replace the portal folder dialog's text field with the shared `<folder-picker>` (`portal/shared/folder-picker.js`, the one Settings uses to add repos, with its Browse… button for the operating system's own folder window). The person picks the folder that holds the case studies; Save stores `<chosen folder>/{repo}` through `POST /api/case-study/settings`, and the dialog shows the resulting path before saving. Change opens the picker at the folder above `{repo}` in the current value. The terminal prompt stays a typed path. Update the browser test, `config-control-panel.md#case-study-folder`, and this plan's Onboarding in the portal decision. (Browse… and the case-study route were replaced below.)
- [x] Make every portal folder picker open the system's folder window first (`<folder-picker>`'s `choose(start)`, used by the repo folders, workspace move, and case study dialogs), browsing in the page only where the window can't open or has failed; remove Browse…; turn the window off in the portal UI suite (`ROBOREPO_FOLDER_WINDOW=off`).
- [x] Describe the setup in the package manifest (kind, setting, wording, suffix, command), with a settings registry the case-study module fills (`case-study.destination`) and one route, `POST /api/config/packages/setup`, replacing `/api/case-study/settings`.

## Validation

`scripts/test/case-study-command-check.mjs`, with a temporary state root, scratch folder, and
destination passed in explicitly:

- `where` with no settings exits non-zero and prints the `config` command.
- `{repo}` expands to the repository name; a `repos` override wins over it; `anonymize` defaults to
  `true`.
- `save` writes the file under the resolved folder and records the ledger entry; `where <plan id>`
  then reports its path.
- `save` refuses, and writes nothing, for: a second save of the same plan id, an existing filename, a
  link at the target filename, a destination whose parent does not exist, a draft outside scratch, a
  draft that is a link out of scratch, a draft in scratch that is not `.md` (including an `.md` link to
  one), and a malformed plan id.
- The real CLI refuses `save` when `ROBOREPO_STATE_ROOT` or `HOME` points somewhere else.
- A failed ledger write leaves no article behind.
- A destination that cannot be written exits non-zero and prints the terminal command.

Also:

- The existing `delivery pr-body` checks (`scripts/test/delivery-operations-check.mjs`) and
  `scripts/test/scratch-command-check.mjs` pass after the reader moves, with only their imports changed.
- `scripts/test/agent-permission-defaults-check.mjs` passes, and shows `save` and `where` allowed and
  `config` asking in both the Claude and Codex renderings.
- `scripts/test/plan-suite-skills-check.mjs`, `scripts/test/package-catalog-check.mjs`,
  `scripts/test/package-relationships-check.mjs`, and
  `roborepo skill audit --check` pass, with no new package-boundary warning.
- Enabling `case-study-pack` with no folder set returns it in the enable result's `setup` list;
  with a folder set, or enabling any other package, returns none. Covered for a single, a
  recommended, and a bulk enable, and the `/api/config/packages` and `/bulk` responses carry it.
- A non-interactive `roborepo package enable case-study-pack` asks nothing and prints the `config`
  command; a scripted interactive run saves a valid folder and reasks after an invalid one.
- Accepting `case-study-pack` as the plan suite's recommendation in a scripted interactive
  `roborepo package enable plan-suite` asks for the folder.
- The first-run wizard prints the `config` command when it turned `case-study-pack` on with no
  folder set, and not otherwise.
- `POST /api/config/packages/setup` saves a valid folder and refuses a relative path, a folder whose
  parent is missing, a package without a setup, and a malformed body, writing nothing on refusal;
  it refuses a request without the portal's origin and token, as `/api/config/permissions` does.
- Every folder picker opens the system's folder window first where it can, and browses in the page
  where it can't or after it fails; the portal UI suite never opens a real window.
- A browser check of the Agents page: turning the package on opens the folder dialog, Save stores
  the folder and the row shows it, Skip leaves the package on with no folder, and turning it on
  from the plan suite's recommendations dialog opens it too.
- `npm run check:prose` and `roborepo doctor` pass. CI runs the full gate.

## Post-merge checks

- [x ] A real `/plan-close` in Claude, in a session with `case-study` listed and a folder set through the onboarding dialog or prompt, writes a case study into that folder with no permission prompt. Closing this plan, which is marked `case_study: write`, is that close. Expected: one new uncommitted file there, named in the close report. Needs the merge: closing this plan, which can only happen after the merge, is the check. Needs a person: it needs an interactive close of a real merged plan and a judgment of the article. Saved by agent 2026-12-13 at a77d78e2, during this plan's `/plan-close` in Claude and before its close commit, with the owner's go-ahead: `roborepo case-study save r39y8kgu <scratch>/case-study.md --json` → `ok: true`, no permission prompt, one new file `~/projects/activedev/diff-notes/content/posts/roborepo/one-guarded-copy-command-instead-of-a-folder-grant.md`, and `roborepo case-study where r39y8kgu` reports it as saved. The validator loop did not converge (12 passes, each finding new wording items, no factual ones); the owner chose to save after the last round's fixes. — Confirmed by the user 2026-12-13: after reading the saved article, "as far as the workflow, it works"; the article's framing (too specific to this toolkit) went to separate work on the case-study skill, PR 165.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md` | A Case Studies section: the three subcommands, the settings file, and what `save` refuses; the folder prompt in `roborepo package enable` |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The last step of `/plan-close`, how to set the folder, and how `/plan-promote` sets `case_study: write` or `skip`. Its Paired Skills section: the relationship table, the line that says the suite recommends nothing, and the `/plan-close` row of the load table (`merged-pr-wrapup` at step 9, which is missing today, and `case-study` at the last step when the session lists it) |
| `docs/user/reference/config-control-panel.md` | The folder dialog when the case-study package turns on, and the row's Change action. The `save-case-study` behavior, `case-study config` among the commands that ask, and the example that says `plan-suite` has nothing left to recommend |
| `docs/internal/config-panel-internals.md` | The guarded allow behaviors and the unsandboxed subcommands it lists |
| `docs/internal/cli-internals.md` | Module rows for `scripts/cli/case-study.mjs` and the shared file reader |
| `docs/internal/package-sources.md` | The `setup` field in `package.config.json`: its fields and the registered settings it may name |
| `docs/internal/portal-architecture.md` | The `/api/config/packages/setup` route and the `setup` list in enable responses |
| `docs/user/reference/repositories.md`, `config-control-panel.md` (workspace move) | Folder pickers open the system's folder window first |
| `globals/packages/plan-suite/skills/plan-close/SKILL.md` | The last step, the Paired Skills row, and the retry path |
| `globals/packages/case-study-pack/skills/case-study/SKILL.md` | Called-from-plan-close section |
| `globals/packages/plan-suite/skills/plan-write/references/plan-schema.md` | `case_study: write` or `skip` frontmatter |
| `globals/packages/plan-suite/skills/plan-promote/SKILL.md` | Setting `case_study` and reporting it under Confirm or update |

## Risks

| Risk | Mitigation |
| --- | --- |
| Closes get longer and use more tokens for users who turned the skill on | Fresh-context helper; only plans marked `case_study: write` get one |
| An anonymized article still leaks a name | The skill's anonymization rules apply, and the file is never committed, so the owner reads it, and runs any check the destination repo has, before publishing |
| `save` becomes a way to copy or write files outside the sandbox | It picks its own destination, reads only Markdown from scratch, refuses a moved state root, and never overwrites; each refusal has a test |
| A caller with the portal's token sets the folder without the `config` ask | Same trust level as the portal's permission writes, which can already allow commands outright; `save` still refuses a folder reached through a link |
| Onboarding sets a folder that later moves or is deleted | `where` refuses before any article is written, and the row's Change action fixes it |
| A Codex draft is deleted before the user saves it | The report says the draft is deleted 14 days after its last change |

## Decision Log

- 2026-12-12: User decision: every portal folder picker opens the system's folder window first, not only the case study dialog's. The window opens when the dialog asks for a folder, and the in-page browsing is the fallback where it can't open. Browse… is removed, since nothing reaches it once the window opens first.
- 2026-12-12: User decision: package setup is described in the package manifest, with code that knows no package (option A, over a generic per-package settings store with declarative checks, which would have moved case-study's settings file and its per-repo overrides). The manifest carries the kind, wording, suffix, command, and the setting it writes; each setting is registered by the feature that uses it. `/api/case-study/settings` (and its GET, which only a check called) gives way to `POST /api/config/packages/setup`. Raised because a package-specific setup id, route, and dialog wiring would have to be copied for each new setup.
- 2026-12-12: The portal UI suite turns the folder window off with `ROBOREPO_FOLDER_WINDOW=off`, over stubbing its route in every spec: with the window opening first, any spec that opens a folder dialog on a desktop would put a real window on the screen (one did, before this switch).
- 2026-11-25: The owner agreed the design in the table under Decisions: last step after cleanup, never blocking; `recommends` row as the on switch, skipped silently; per-user setting with `{repo}` and per-repo overrides, not `plans-config.json`; skip when unset; a single `roborepo case-study save` writer instead of widening the sandbox; no commit in the destination; only plans with a real design decision; `case_study: skip` to opt out; anonymize by default.
- 2026-11-25: The owner chose a one-time, session-wide grant of the destination folder over a single `roborepo case-study save` writer, so the helper can write and revise the file directly. `save` became `record`, which only updates the ledger.
- 2026-11-25: The owner reverted to drafting in scratch and copying in with `roborepo case-study save`: a folder grant would let the agent edit any file there for the session, while `save` touches only the one new file and needs no prompt. `record` folded back into `save`.
- 2026-12-09: On Codex, the owner chose to run the save command themselves. Codex keeps allowed commands inside its sandbox, so the alternatives were granting it the destination folder, which would let any Codex session in that repo change existing files there, or skipping case studies on Codex.
- 2026-12-09: The silent skip comes from the row's own `Load when` condition instead of a new sentence in the shared skill-loading rule. The behavior is the same, and no rule every session loads has to grow.
- 2026-12-09: `save` accepts only a Markdown file from scratch and refuses a moved state root. It runs unprompted outside Claude's sandbox, so without both checks an agent could use it to copy any file or write to any folder.
- 2026-12-09: The helper does not read the destination repo, which keeps the promise that only the one new file is touched. The skill's tag and blacklist steps, which need files from that repo, are left to the owner.
- 2026-12-10: Ledger entries match on repository id and plan id together, not plan id alone. Plan ids are unique only within one repo, so the plan id alone could report another repo's article as this plan's.
- 2026-12-10: `save` refuses a missing or one-word ASCII title, over accepting any title. A one-word title could produce `claude.md` or `agents.md`, which a harness loads as instructions, and macOS ignores case in filenames.
- 2026-12-10: A repo folder name that starts with `.` cannot fill `{repo}`, over passing it through. `..` or a hidden folder would move the destination somewhere the user did not set; an override covers the rare real case.
- 2026-12-10: `where` also exits non-zero when the destination's parent folder is missing, over leaving that to `save`. The article is expensive to write, so the step stops before writing one that cannot be saved.
- 2026-12-10: A destination must be absolute or start with `~/`, over accepting relative paths. A relative path would resolve differently in each checkout.
- 2026-12-10: The terminal command `save` prints runs from the primary checkout, over the folder `save` ran in. The plan's worktree is already removed when the user pastes it.
- 2026-12-10: A malformed settings or ledger file is refused, over starting a fresh one, which would lose the user's folders or the record of saved plans.
- 2026-12-10: `save` and `where` refuse a destination reached through a link below the account's home, over following it. The folder can sit in a checkout an agent may write, so a swapped link would aim the unprompted save at any folder. A user whose folder is really a link sets its real path.

- 2026-12-10: User decision: the plan's author decides whether it gets a case study, through `/plan-promote` setting `case_study: write` or `skip`, instead of `/plan-close` judging whether the plan records a choice between real alternatives. Nearly every promoted plan logs such a choice, so the old gate let small fixes through. A plan with no line gets none, over falling back to the old judgment, so the rule stays one a person can see and change. Plans prepared before the skill was on need the line added by hand or a `/plan-promote` refinement.
- 2026-12-11: User decision: the two real `/plan-close` checks move from Not tested to Post-merge checks, over installing this branch's skills locally to run them now. Both need the new `/plan-close` step, which is installed from `main` only after the merge, and closing this plan exercises the Claude check itself.
- 2026-12-11: User decision: setting the case study folder is part of opting in, asked when the case-study package turns on in the portal or an interactive CLI enable, over leaving it to `roborepo case-study config` after a refused close. Added to this plan rather than a new one. The package declares its setup step, but only the case-study folder is built: `github-agent-identity`'s token setup does not fit a one-field dialog.
- 2026-12-11: The onboarding work goes on a new branch, `case-study-folder-onboarding`, from `main`, over the plan's old branch. PR 154 merged that branch, so new commits there would have no open pull request.
- 2026-12-11: Setup steps live in one registry, `scripts/cli/package-setup.mjs`, keyed by setup id, over case-study code inside `packages.mjs` and the portal. The validator, the enable result, the terminal prompt, the wizard line, and the row view all need the same id list and the same "is it done" test, and a second setup would add one entry.
- 2026-12-11: A workspace or Git package that declares `setup` is refused at catalog load, like any other invalid manifest field, over ignoring the field. A setup writes the user's own settings, and a silently dropped field would hide a manifest error from its author.
- 2026-12-11: `case-study config --destination` keeps accepting a folder whose parent is missing, over routing it through `setDefaultDestination`. The plan scopes the parent check to the onboarding paths, and `where` already refuses such a folder before any article is written.
- 2026-12-11: The terminal prompt is checked through an injected prompter in `package-setup-check.mjs`, over a pseudo-terminal. A pseudo-terminal needs a different command on each CI platform (`script` differs between macOS and Linux and is missing on Windows), while the injected prompter runs the same `enablePackageCommand` path.
- 2026-12-12: The Codex Post-merge check stays in Post-merge checks, with its reason reworded to the real dependency (a merged plan marked `case_study: write` to close), over moving it to Not tested as the validator offered: the owner decided on 2026-12-11 that both real closes are Post-merge checks.
- 2026-12-12: The setup carries the `suffix` the portal dialog adds to the chosen folder, over hard-coding `{repo}` in the dialog (first in the code registry, now in the manifest). The dialog's typed field is removed rather than kept as a second mode, since no setup needs it.
- 2026-12-12: The shared folder picker's `open()` resolves true, false or null (superseded), over the dialog reading the picker's status text, so a caller can tell a failed open from a finished one.
- 2026-12-12: User decision: the case study folder dialog opens the operating system's folder window first, without the in-page picker shown before it; the in-page picker stays only as the fallback where the window can't open.
- 2026-12-12: User decision: the portal sets the case study folder with a folder picker, not a typed field. It reuses the shared `<folder-picker>` that Settings uses to add repos, so the native folder window comes with it.
- 2026-12-11: The row's folder line shows only while the package is on and only on page rows, not in the recommendations dialog, over always. An off package asks for nothing, and the dialog's rows are there to switch packages on.
- 2026-12-13: User decision: the Codex post-merge check (a real Codex `/plan-close` ending with a save command that works when pasted) is dropped, over keeping the plan open. One close cannot exercise both the Claude and the Codex path, and no other merged plan is marked `case_study: write`. The owner asked to close this plan after the Claude close was confirmed ("can we close this plan and session?"). The Codex path stays covered by `case-study-command-check.mjs` (a destination that cannot be written exits non-zero and prints the terminal command), and is exercised live by the next plan marked `case_study: write` that the owner closes in Codex.

## Review

### Findings

- [x] A destination folder, or its parent, swapped for a link let `save` write an article into any folder — fixed (68214326)
- [x] The `/plan-close` report dropped the draft's path when a save was refused — fixed (68214326)
- [x] `case-study.mjs` had its own copy of the shared shell quoting — fixed (68214326)
- [x] No test covered a folder swapped for a link while a save runs — fixed (209a37c6)
- [x] The guide's /plan-close step list still promised an article for every plan — fixed (96dcc77d)
- [x] No check covered /plan-promote setting `case_study`, the only way a plan gets a case study — fixed (96dcc77d)
- [x] No check covered `case_study: skip` validating cleanly, the value most plans carry — fixed (c2c26b4a)
- [x] Review: the ledger-failure test locked the state folder, so the save stopped at its lock and never exercised the undo after a failed ledger write — fixed in review (bff0314f)
- [x] Onboarding: no browser test showed the folder dialog opening after a section's Select All — fixed (e96cf6b9)
- [x] Onboarding: the Post-merge checks' "Needs the merge" reasons named the `/plan-close` step, which landed in PR 154 — reworded to the onboarding this branch adds
- [x] Onboarding: the folder dialog's browser test refused the home folder, a rule the server does not have — now refuses a folder removed after the picker listed it, with the server's own reason (88f8985a)
- [x] Onboarding: the Codex Post-merge check's "Needs the merge" reason named the installed CLI, which a person can run from the branch — reworded to the real dependency, a merged plan marked `case_study: write` to close
- [x] Onboarding: a folder window left open by a dismissed dialog could choose the folder for the next dialog, or switch it to in-page browsing when it failed — the picker now ignores a window answered after a later choose, open or clear, and a second window refused because one is open is shown as such, not as a failure (browser test fails without the guard)
- [x] Onboarding: the "already open" refusal told the person to choose in the old window, whose answer the picker drops — now says to close it and choose again, and clears once it closes (3ead90f9)
- [x] Onboarding: the testing doc did not name `ROBOREPO_FOLDER_WINDOW=off`, the switch that keeps the portal UI suite from opening real windows — added (3ead90f9)
- [x] Onboarding: on Change, a folder chosen in the window that the portal could not open was replaced by the home folder, with the reason wiped and Save on — the picker now keeps the reason and reports no choice (4e6a7af7; browser test fails without the fix)

### Verification

- Validation: clean on pass 3 at 209a37c6 (fresh-context subagent)
- Validation: after the opt-in decision, clean on pass 6 at c2c26b4a (fresh-context subagent). The note it raised, reporting a plan marked `skip` as such, was fixed after that pass in f1e465f4 and not revalidated.
- Base failure: `package-catalog-check.mjs` fails on `main` too when run with this machine's real home ("tighten should be last in Code Conventions"), because the user's own local skills sort after it. It passes with a clean home.
- Base failure: `cli-surface-integration-check.mjs` fails on some runs on `main` too, at the same assertion ("single-repo refresh should leave other cached ahead repos in the main list"). Twelve alternating runs: `main` failed 1 of 6, this branch 2 of 6.
- Review: CI green at 8c7a0120 (ubuntu, macOS, windows-installer); base `main` at 4ddb19c1, already merged in
- Review: plan checks passed at 8c7a0120: case-study-command, delivery-operations, scratch-command, agent-permission-defaults, plan-suite-skills, package-relationships, plan-store, `roborepo skill audit --check`, `npm run check:prose`
- Review: Validator pass 1 at 8c7a0120 (fresh-context subagent): 1 actionable finding. Notes left open: a folder set in other letter case whose last name has no letters is refused (fails closed); the guarded reader accepts a hard link (Claude's sandbox already refuses linking a read-denied file)
- Review: Validator pass 2 at eca4ce31 (fresh-context subagent): clean. The new ledger-failure case fails when the save's undo is disabled and passes with it
- Review: CI green at eca4ce31 (ubuntu, macOS, windows-installer). macOS first got no runner (job ran 15 min with no steps) and passed on one `roborepo delivery retry-ci`
- Review: approval of eca4ce31 given by the owner on 2026-12-11 in the /plan-review session, answering "Approve … at commit eca4ce31" with "Approve eca4ce31"
- Review: CodeRabbit's six comments at 08862b2d were already fixed by later commits (one lock per save, creation inside the checked folder, per-repo scratch name, quoted test paths)
- Close: approval fresh at eca4ce31 (no authored commits after it); main at 1f8db436 has the same tree as eca4ce31
- Absorbing commit: a77d78e21a8dffe5565de1e34c903a85cfa77c3c
- Close: focused checks passed on main at 1f8db436 (case-study-command, delivery-operations, scratch-command, agent-permission-defaults, plan-suite-skills, package-relationships); the first two need git worktrees in temp repos, so they ran outside the agent sandbox
- Close: post-merge command `roborepo update` ran at 1f8db436 and installed the new plan-close, plan-promote, plan-write and case-study skills
- Onboarding: Validator pass 1 at 56a56dc1 (fresh-context subagent): 2 actionable findings, both fixed; its note that a partly blocked enable skipped the folder question was fixed too (e96cf6b9). Not yet revalidated.
- Onboarding: `npm run test:portal-ui` locally at 56a56dc1: 316 passed, 13 failed, none on the Agents page (branch-protection 10, plans-backlog:674, repository-scope:419, repository-sources:245). A rerun of those four files at e96cf6b9 fails the branch-protection tests again. CI runs the same suite and is green on `main`; PR 162's CI decides whether they are local-only.
- Onboarding: Validator pass 2 at 7cfc8e49 (fresh-context subagent): 2 actionable findings, both fixed in 88f8985a; its note that the folder picker kept an earlier dialog's folder when a saved folder was gone is fixed there too (`open()` resolves whether it showed the folder, with a browser assertion); its note that only a check calls `GET /api/case-study/settings` is left, since the plan names that route
- Onboarding: at 88f8985a, the folder dialog test and the repo dialog's folder-picker tests passed (8/8, `npm run test:portal-ui` filtered), and `package-setup-check.mjs` passed
- Onboarding: Validator pass 3 at 88f8985a (fresh-context subagent): clean; the loop ended there. Its notes, left as they are: Change on a saved folder without `{repo}` stores that folder with `/{repo}` added (the preview shows it first), and a partly blocked enable in the portal does not ask for the folder, which no package can reach today since `case-study-pack` has no `requires` edges
- Onboarding: CI green at 88f8985a (ubuntu, macOS, windows-installer), so the 13 local `npm run test:portal-ui` failures are local-only: branch-protection's 10 fail on this machine's GitHub state (panel reads "unavailable" where the test expects "missing"), and plans-backlog:674, repository-scope:419 and repository-sources:245 passed on a local rerun at e96cf6b9
- Onboarding: Validator pass 4 at c8ac1112 (fresh-context subagent), over the native-first pickers and the manifest-described setup: 1 actionable finding (the stale folder window), fixed; notes fixed: a stray blank line in `package-catalog.mjs`, a comment linking the two copies of the case study config command, and plan rows still naming the old setup id and route. Its note that no browser test opens the workspace move dialog with the window available is left: all three dialogs share `choose()`, which the repo and case study tests cover.
- Onboarding: Validator pass 5 at 1401fc57 (fresh-context subagent): 2 actionable findings (the refusal's wording, the testing doc), fixed in 3ead90f9; its note that `setDefaultDestination` returned an unread `settingsPath` was fixed too.
- Onboarding: Validator pass 6 at 3ead90f9 (fresh-context subagent): 1 actionable finding (the home fallback after a refused window choice), fixed in 4e6a7af7; its notes fixed too: plan-suite.md now says the portal row offers Set after a skip, config-control-panel.md names Choose Another Folder…, and case-study-command-check holds the two copies of the config command equal.
- Onboarding: Validator pass 7 at 4e6a7af7 (fresh-context subagent): clean; the loop ended there. Its two notes were fixed after it: the Claude Post-merge check's reason and Waiting line now name only the close and the onboarding, and repositories.md names Choose Folder… as well as Choose Another Folder…. Not revalidated: those two wording edits.
- Onboarding: `roborepo doctor` at 4e6a7af7 → passed (104 checks; one warning that Node is behind the latest v26 security release, a machine setting).
- Onboarding: CI green at 5585dc93 (ubuntu, macOS, windows-installer, CodeRabbit).
- Onboarding review: base `main` at b277cbf2 merged in (ac600d6e); one import conflict in `scripts/cli/packages.mjs` resolved by keeping both imports (the setup helpers and `harnessInstalled`). CI green at ac600d6e (ubuntu, macOS, windows-installer, CodeRabbit)
- Onboarding review: plan checks passed at ac600d6e: package-setup, case-study-command, config-bulk-toggle, package-relationships, delivery-operations, scratch-command, agent-permission-defaults, plan-suite-skills, plan-store, portal-folders-route, `roborepo skill audit --check`, `npm run check:prose`; package-catalog-check fails with the machine's real home only (base failure above)
- Onboarding review: Validator pass 1 at ac600d6e (fresh-context subagent, `git diff main...HEAD`): clean. Notes left: no browser test opens the workspace move dialog with the window available; Change on a gone folder whose window then fails loses the window's error when the picker falls back to home
- Onboarding review: CodeRabbit's nine comments at ac600d6e handled in 3f9709e0, 2ebfd8a3, bf13ae71, fc1d973d
- Onboarding review: Validator pass 2 at fc1d973d (fresh-context subagent): 2 actionable findings in the config-read sequencing, fixed in 7ae71b7e. Pass 3 at 7ae71b7e: clean; its note that `reloadSetup` has no catch of its own is left
- Onboarding review: at 7ae71b7e, `npm run test:portal-ui` filtered to portal-ui.spec.mjs and repository-sources.spec.mjs passed (127/127, `ROBOREPO_FOLDER_WINDOW=off`); at fc1d973d, package-setup, case-study-command, config-bulk-toggle, package-relationships and portal-folders-route checks passed, and package-catalog-check passed with a clean home
- Onboarding review: CI green at 7ae71b7e (ubuntu, macOS, windows-installer)
- Onboarding review: approval of 7ae71b7e given by the owner on 2026-12-13 in the /plan-review session, answering "Approve … at commit 7ae71b7e?" with "Approve 7ae71b7e"
- Close (2026-12-13): approval fresh at 7ae71b7e, the branch tip; main at a77d78e2 (PR 162) has the same tree as 7ae71b7e
- Close: CI green on main at a77d78e2 (check ubuntu-latest, check macos-latest, windows-installer; run 49081065173)
- Close: focused checks passed on main at a77d78e2: package-setup, case-study-command, config-bulk-toggle, package-relationships, plan-suite-skills, portal-folders-route, agent-permission-defaults (the first three need local ports and temp-repo worktrees, so they ran outside the agent sandbox)
- Close: `roborepo plans validate r39y8kgu` → 0 findings
- Close: post-merge command `roborepo update` ran at a77d78e2
- Close: docs of record spot-checked against a77d78e2: `/api/config/packages/setup` in `docs/internal/portal-architecture.md`, `case-study.destination` in `docs/internal/package-sources.md`, Case Studies in `docs/user/reference/roborepo-cli.md`, `config-control-panel.md` and `plan-suite.md`; no reference to the removed `/api/case-study/settings` remains
- Close: the case study was saved during this close, before its commit: `~/projects/activedev/diff-notes/content/posts/roborepo/one-guarded-copy-command-instead-of-a-folder-grant.md` (uncommitted). Its validator loop did not converge (12 passes, wording items only), and the owner chose to save it

### Result

- Status: complete
- Reviewed implementation commit: 7ae71b7ea19b2256bf6f13fa6fd79805ffe426db
- Base commit: b277cbf206545700ec686defbb6531994c89b1f9

### Approval
- Decision: approved
- Reviewed implementation commit: 7ae71b7ea19b2256bf6f13fa6fd79805ffe426db
- Confirmed by: human
