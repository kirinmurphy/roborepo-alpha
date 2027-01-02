# Testing RoboRepo

## Purpose

This is the maintainer runbook for choosing and running RoboRepo tests. The repository has several
test layers because it manages three different things at once: source checkout behavior, packaged
npm behavior, and machine-local harness state.

Use the smallest layer that proves the change. Before publishing, run the full publish matrix.

Use [`test-scenarios.md`](test-scenarios.md) to choose the environment. Use this doc to choose the
test command/suite. For package and user-content journeys, see
[Verify package and user-content behavior](package-user-content-testing.md).

## Test Layers

| Layer | Command | Covers | Notes |
| --- | --- | --- | --- |
| Full CI parity gate | `npm run check` | `scripts/test/ci.sh`: everything below that CI runs, on both legs | CI runs it on every pull request and every push to main. Run it locally only for CI, workflow, or test-orchestration changes, a release, or on request. |
| Pre-push check | `bash scripts/test/pre-push-check.sh <remote> [<url>]` with git's ref lines on stdin | doctor, docs references, `git diff --check` over the pushed commits | Runs from the repository `pre-push` hook. Stays under 10 seconds. |
| Repo health | `bash scripts/doctor.sh --quiet` | generated-file drift, manifest data, links, script health, and whether the installed harness config is behind what `roborepo update` would install (a warning; `scripts/cli/install-drift.mjs`) | `roborepo doctor --installed` adds live installed-path checks and turns that warning into a failure. |
| Main smoke suite | `npm test` | fast repository behavior and simulated package mode | Alias for `scripts/test/test-cli.sh --quiet`. |
| Install/uninstall collisions | `bash scripts/test/test-install-collisions.sh` | conflict policy, managed-copy reclaim, uninstall cleanliness against real fixture homes | Not covered by `npm test`. The only layer that proves uninstall leaves no remnants. |
| Live install smoke | `npm run test:install-smoke` | whether *this machine's* install matches the repo: hook scripts byte-current and registered, package rules rendered, enabled ids real, skill links resolve | Read-only, and deliberately not in `npm test` or CI — there is no live install to inspect there. Run it after `roborepo update`. Complements doctor, which compares installed hook scripts with their sources but not their registration or package rules. |
| Package artifact smoke | `npm run test:package-install` | real `npm pack`, isolated global install, package-mode lifecycle, appRoot immutability | Requires a clean worktree only when retaining an artifact with `--output-dir`. |
| Release preflight | `npm run publish:npm -- --dry-run` | npm auth, registry availability, release checks | Does not write a version or publish. |
| Targeted Node checks | `node scripts/test/<name>.mjs` | one behavior surface | Preferred while debugging a specific regression. |
| Hermetic rerun | `bash scripts/test/hermetic-suite.sh --quiet` | the main suite under a temp `HOME` and a PATH with no harness executables | Reproduces CI-runner conditions locally. A test that fails only here is reading ambient machine state. |
| Portal UI suite | `npm run test:portal-ui` (`node scripts/test/portal-ui/run.mjs <spec>` for one spec) | the portal in Chromium against one hermetic server shared by every spec | The server never sees the host's harnesses: `host-harness-isolation.mjs` shadows provider executables on `PATH` with failing stubs and points macOS desktop-app discovery at a missing root. Without that, a harness installed on the developer's machine is set up mid-suite and changes what later specs see. `run.mjs` also sets `ROBOREPO_FOLDER_WINDOW=off`, since folder pickers open the system's folder window as soon as a dialog asks for a folder: without it the suite puts real windows on a desktop. Set it too when starting a portal by hand for a browser test. |
| Portal smoke | `roborepo web --no-open --port <port>` plus `curl`/browser checks | local portal routes and API snapshots | Start under direct control and stop with Ctrl-C. Do not use detached mode for test runs. |

## Required Cleanup Gate

Before handing off or closing any merge-from-main, generated-file, harness/provider, package/test, or
CI/workflow change, run:

```sh
bash scripts/doctor.sh --quiet
git diff --check
```

`doctor.sh` is the cross-harness repo-health gate. It derives provider and harness expectations from
the repo manifests and registry, then checks generated permissions/rules, command catalog shape,
orphaned tests, shell syntax, and related repository invariants. Do not substitute a narrower render
or targeted test check when the touched surface is harness/provider/test/CI plumbing.

## Pre-push Check and CI

CI is the full gate. A push runs the fast pre-push check, which refuses the push on failure and
names each failed check; CI then runs `npm run check` on Linux and macOS. Agents and the user keep
working while CI runs and read its result when it lands, rather than reproducing it locally.

The pre-push check catches the mistakes that have turned main red: skill structure limits and
generated-output drift (doctor), broken doc links, and whitespace errors or conflict markers in the
pushed commits. Doctor and the docs check read the working tree, not the pushed commits, so a dirty
tree can make them disagree with what is pushed; CI covers that gap. The check skips doctor's Node
release lookup (`ROBOREPO_SKIP_NODE_RELEASE_CHECK=1`) and its branch protection read
(`ROBOREPO_SKIP_PROTECTION_CHECK=1`) and agent identity read (`ROBOREPO_SKIP_AGENT_IDENTITY_CHECK=1`), and makes no network calls beyond the push's
own remote, which it asks for its default branch only when `<remote>/HEAD` is not recorded. It does
not run the plan validator: CI does not
validate plans, and the lifecycle transition commands already validate each plan they move.

The hook is per clone. `./scripts/install/main.sh` turns it on in a dev clone by setting
`core.hooksPath` to `scripts/git-hooks`, and `--dry-run` only reports that it would. It leaves a
value that is already set alone, and does nothing in package mode. Linked worktrees share the
clone's config, so this covers the primary checkout and every worktree. Git reads one hooks
directory, so the installer warns about what stops running: the hooks in `.git/hooks`, or a
`core.hooksPath` from global or system config.

A clone that has not run the installer skips the check until this runs:

```sh
git config core.hooksPath scripts/git-hooks
```

Agent pushes reach the hook through RoboRepo's agent `pre-push`, which chains to it only once this
repository is trusted (`roborepo git trust` in the primary checkout; see
`docs/internal/hooks-internals.md`). Until then an agent push skips the check, and CI is the gate.

Portal UI specs retry once on CI (`retries` in `scripts/test/portal-ui/playwright.config.mjs`). The
`list` reporter marks a test that passed on retry as flaky; that marker is the only signal of a new
flake, so read it when a CI run passes with retries.

### Require CI before merging to main

GitHub blocks an ordinary merge to `main` while CI is pending or failing because the
`roborepo-main-merge` ruleset requires the CI job names as status checks. `roborepo protect`
creates that ruleset and keeps it current; the rules and states are in
[Branch protection](../user/reference/roborepo-cli.md#branch-protection).

The repository owner runs these steps, since the command needs repo admin rights:

1. From a checkout of this repository, run `roborepo protect`. It prints the rulesets it will
   create or update, then the state it ends in. Expect `protected`.
2. Read the **Other rulesets** lines of the report. Each hand-made ruleset marked as covered is
   safe to delete in the repository's GitHub settings under **Rulesets**. Leave any that the report
   says is still needed.
3. Run `roborepo protect --check`. It reports `protected` and exits 0.
4. On a PR with a failing or pending required check, verify that the ordinary merge path is
   blocked.

After a CI job is added, removed, or renamed in `.github/workflows/ci.yml`, the state reads
`drifted` as soon as a pull request with the change has a successful run, before it merges. The
pull request that renames a job is itself held by the old check name, so the owner merges it with
the admin bypass and only then runs `roborepo protect` again. `roborepo doctor` reports the drift as a hint.
Removing a workflow file from `.github/workflows/`, or its `pull_request` trigger, drops its checks the
same way once the change has merged: a workflow counts only while its file on the default branch names
the `pull_request` event outside comment lines. A default branch with no such file and code scanning's
default setup off requires no checks at all.

`scripts/test/protect-check.mjs`, `scripts/test/doctor-protection-check.mjs`, and
`scripts/test/portal-ui/branch-protection.spec.mjs` cover the command, the doctor line, and the
portal against a fake `gh` (`scripts/test/lib/fake-gh.mjs`) that answers the ruleset API from a
JSON state file. None of them reaches GitHub. The fake also serves the default branch's
`.github/workflows/` folder from the state's `workflowFiles` list (by default, every fake
workflow's path). An empty list makes the folder answer 404, and the `workflows-rate-limited`
(403) and `workflows-error` (502) failures make the read fail. Each listed file's text is
`on: pull_request` unless the state's `workflowTexts` maps its path to another text; `null` there
answers 404, an empty string answers with no content, and the `workflow-text-error` (502) failure
makes the file reads fail.

## Publish Matrix

Before an npm publish decision, run these commands from a clean `main` checkout with Node 22 or
newer:

```sh
node -v
roborepo doctor --installed
npm run test:install-smoke
npm test
bash scripts/test/test-install-collisions.sh
npm run pack:dry-run
npm run test:package-install
npm run --silent test:publish-npm
bash -n scripts/release/publish-npm.sh
git diff --check
```

For high-risk integration reviews, also run the relevant direct tests instead of relying only on
`npm test`. The post-merge review before the beta package cut used this focused set:

```sh
node scripts/test/dry-run-purity-check.mjs
node scripts/test/managed-uninstall-check.mjs
node scripts/test/cli-surface-integration-check.mjs
node scripts/test/repo-write-scope-check.mjs
node scripts/test/permissions-render-live-characterization-check.mjs
node scripts/test/config-synthetic-provider-check.mjs
node scripts/test/harness-cohort-presentation-check.mjs
node scripts/test/config-source-harness-check.mjs
node scripts/test/retention-policy-check.mjs
node scripts/test/telemetry-store-bounds-check.mjs
node scripts/test/maintenance-stores-check.mjs
node scripts/test/package-catalog-check.mjs
node scripts/test/package-lifecycle-check.mjs
node scripts/test/package-default-enabled-check.mjs
node scripts/test/initialization-lifecycle-check.mjs
node scripts/test/package-catalog-harness-check.mjs
node scripts/test/package-config-patches-check.mjs
node scripts/test/root-config-state-check.mjs
node scripts/test/harness-hooks-write-remove-characterization-check.mjs
node scripts/test/harness-mcp-remove-characterization-check.mjs
node scripts/test/mcp-package-lifecycle-characterization-check.mjs
node scripts/test/repositories-check.mjs
node scripts/test/developer-runtime-check.mjs
node scripts/test/usage-domain-check.mjs
```

Do not run broad `npm run test:*` sweeps as one foreground command. They are harder to diagnose and
can exceed terminal timeouts. Run direct checks in small batches and record pass/fail lines.

## Portal Smoke

Use `roborepo web`, not `node scripts/cli/main.mjs web`, unless the test is specifically about the
composition root. The CLI command is the supported surface.

```sh
roborepo web --no-open --port 58473
curl -fsS http://127.0.0.1:58473/agents
curl -fsS http://127.0.0.1:58473/api/config
curl -fsS http://127.0.0.1:58473/api/maintenance/uninstall/preview
```

Stop the server with Ctrl-C after the smoke. The uninstall preview route is safe; it returns the
planned cleanup and `workspacePreserved`. Do not call `POST /api/maintenance/uninstall` during
publish verification.

When browser automation is available, use it for DOM-level checks: page load, console errors,
network failures, and the visible Uninstall panel. Without browser automation, `/agents`,
`/api/config`, and the uninstall preview are acceptable browser-equivalent smoke checks, but record
that no real browser was used.

## Adding A Test

Write the check, then wire it into a runner. `scripts/doctor.sh` fails when any file under
`scripts/test/` is invoked by neither `test-cli.sh`, an `npm run test:*` script that CI directly
calls, nor a CI job — because a test nothing runs asserts nothing, which is exactly how an uninstall
defect once survived a full review pass. A `package.json` script by itself is only a named entry
point; it must still be reached by CI or the main test runner.

When that check fails, add the file to a runner. Only if it is genuinely not a suite entry point —
a child process, a benchmark, a manual smoke that binds a port — add it to `EXEMPT` in
`scripts/test/orphan-test-check.mjs` along with the reason it is not automated.

## Delivery In Every Harness

`roborepo dev delivery-check --deliver` is the one check that runs real agents. Run it after a change
to the delivery rules, `roborepo delivery next`, a permission hook or plugin, or a harness's rendered
permissions, once `roborepo update` has installed that change: the sessions use the installed
RoboRepo, not the checkout the command runs from. It is never part of CI, because it uses model tokens, opens real
pull requests, and takes about an hour per harness. `roborepo dev delivery-check-preview` says what it
would run and starts nothing. See
[Development checkout helpers](../user/reference/roborepo-cli.md#development-checkout-helpers).

What CI covers instead: `dev-delivery-check-check.mjs` runs the command with stand-in sessions and a
stand-in Git host, and `session-log-check.mjs` reads one trimmed log in each harness's own format
(`scripts/test/fixtures/session-logs/`). A harness that changes its log format passes both and fails
only the real run, which then reports no log or an empty command list.

## Temporary Files

`scripts/test/run-checks.mjs` and `scripts/test/test-cli.sh` give each run its own temp folder,
`roborepo-tests-<uid>/run-<pid>-<time>/` under the temp root (one private folder per account), and set `TMPDIR`, `TEMP`, and `TMP` to it
for everything the run starts. The runner removes the folder when it ends, so a suite that calls
`mkdtemp` and never cleans up leaves nothing behind. At start a run also removes the folders of
earlier runs whose process no longer exists, which catches a crashed or killed run; a folder whose
process may still be alive, including one a sandbox hides, is left alone. The helper is
`scripts/test/lib/run-tmpdir.mjs`. A suite run directly with `node` gets no run folder, so it
should still remove what it creates.

## Sandbox Notes

Codex and Claude sandboxes can block checks that are valid on the host machine:

| Symptom | Action |
| --- | --- |
| `scripts/test/agent-git-hook-trust-check.mjs` cannot write `.git/config` under the checkout's `.tmp/` | Rerun it outside the sandbox. Its fixtures cannot use the system temp folder, because the agent Git hooks never trust a checkout there, and Claude's sandbox refuses Git metadata inside the checkout. CI runs it unsandboxed. |
| `npm pack` reports it could not write `~/.npm/_logs` | Rerun `npm run test:package-install` once outside the sandbox. |
| `node-release-health.mjs --check` says the Node release check was skipped, in Codex | Expected: Codex's sandbox ends a command that contacts nodejs.org. |
| A Codex command ends with `Network access to "<allowed host>" was blocked: local/private network addresses…` | Run it again. Codex's proxy gives that reason when the host's DNS lookup fails or takes over two seconds. |
| localhost bind or fetch returns `EPERM` | Rerun the `roborepo web` or `curl` smoke outside the sandbox. |
| `roborepo harness refresh` cannot write `~/.roborepo/harnesses/state.json` | Rerun it outside the sandbox when validating real machine state. |

Do not work around these by changing test paths or using a different command surface. Record the
first sandbox failure and the escalated rerun result.

## Known Non-Publish Failures

These are tracked separately and should not be reported as new publish regressions without fresh
evidence:

| Check | Current classification |
| --- | --- |
| `node scripts/test/cli-surface-integration-check.mjs` | Load-sensitive flake in its `expect`-driven remote-sync PTY block, which uses fixed timeouts. Passes in isolation and fails under concurrent load, so rerun it alone before calling a failure a regression. Also surfaces through `npm test` as `lifecycle: CLI surface help/menu/removed routes work in sandbox`. |

Both previously listed entries are fixed and no longer expected to fail:

- `usage-statusline-check.mjs` asserted `Context: 70% used`. The renderer has emitted a bare
  percentage since the feature's first commit, and the implementation plan's own format table
  specifies `Context: 42% · 5h: — · Weekly: —`, so the assertion was wrong when written rather than
  drifting later. The test now matches the specified format.
- `agent-run-coverage-check.mjs` reported `roborepo init`, `library`, and `uninstall` unclassified.
  All three mutate state — `init` sets up the installation, `library` writes preset state through
  `markOnboarded()`, `uninstall` removes managed config — so all three are now in the
  `mutate-harness-config` (`ask`) behavior.

`node scripts/test/hook-composition-check.mjs` is part of the passing main suite and should not be
classified as a known failure.

`node scripts/test/usage-domain-check.mjs` covers the usage threshold/domain behavior and should
still pass when statusline text formatting is not the subject under review.

## Platform Coverage

CI runs the main suite on macOS and Linux, plus a Windows PowerShell parser/parity check for the
installer. A local macOS publish review does not prove Linux or Windows lifecycle behavior unless
those CI jobs or equivalent local environments are run.

## Codex credential verification

Credential projection and native enforcement have different evidence requirements:

| Check | What it establishes | Availability |
| --- | --- | --- |
| `node scripts/test/codex-credential-projection-check.mjs` | All 15 patterns as 29 Codex paths (filename wildcards become exact names; on Linux, root-anchored globs land under `~` and `/tmp`), resolved buckets, write modes, portable anchors, roots, reapply | Deterministic CI group |
| `node scripts/test/codex-credential-enforcement-check.mjs` | Native command boundary, controls and descendants, folder delete and rename | Explicit macOS probe |
| `node scripts/test/codex-guarded-commands-native-check.mjs` | In two repos with one install: a sandboxed `delivery worktree` stops with the blocked message, the escalated run is approved by the hook and runs, `delivery commit` lands, a raw escalated `git commit` is not approved, `plans init` creates a store, both commands run in a repo whose SSH remote the agent identity reroutes, and an SSH-remote fetch without the identity stops before connecting | Explicit native check, local stand-in model |
| `node scripts/test/codex-hook-folders-check.mjs` | The two folders real Codex gives the approval hook: the command's folder as input `cwd`, the session's as the hook's working directory | Explicit native check, local stand-in model |

The native runner discovers the executable through the provider, renders into a temporary
`CODEX_HOME`, and launches fresh native sandboxes for both profiles with managed requirements
included. It uses synthetic credentials only. Its unrestricted control proves the files are
accessible; removing denies must make the negative controls fail. Direct Node file reads,
`cat`, shell, `xargs`, descendant Node processes, symlinks, ten-level paths, new matching files,
public files, templates and read-only writes are asserted.

On October 26, 2026, macOS Codex CLI `0.163.0-alpha.11.2` passed both profiles with 31 synthetic
file cases each. On December 20, 2026, Codex CLI `0.175.0` passed both profiles with the exact-name
list, 59 file cases each, and a workspace folder could be renamed and deleted. CLI and desktop discovery resolved the same bundled executable; this does not
certify desktop session tools. Product structured-read tools, browser, MCP, escalated processes,
Linux and Windows are unverified. The probe emits these limits alongside executable/version,
platform, policy source, profiles, controls and results.

A missing binary, unverified platform or unusable nested sandbox exits `2` with `unavailable`;
an assertion failure exits nonzero. Neither is a passing enforcement gate. In a chat sandbox,
`sandbox_apply: Operation not permitted` requires an authorized host-side launch of the same
runner, whose tested commands still run inside Codex's native sandbox. It is excluded from
ordinary CI groups so skipping a local probe cannot imply supported-runtime certification.

The read-only live configuration query on the same binary returned project, user and system
layers, `on-request`, `managed-workspace`, network disabled, no filesystem denies and no managed
requirements. That describes the installed configuration before apply, not this branch's rendered
profile or an existing desktop session. For platform glob limits and configuration precedence,
consult [official permission documentation](https://learn.chatgpt.com/docs/permissions).

## Claude sandbox verification

| Check | What it establishes | Availability |
| --- | --- | --- |
| `node scripts/test/claude-sandbox-projection-check.mjs` | The rendered `sandbox` key for every bucket of `sandbox-shell`, `reach-allowed-hosts`, `reach-claude-log-upload`, and `read-secrets`; `go-online` has no effect; the defaults changed with the sandbox (`delete-files` allow, `merge-pull-requests` ask, `git checkout` and `git switch` excluded with their ask rule kept, `plans sync-base` allowed); unrelated keys and hooks survive; reapply is stable; Codex ignores the new kinds; the recorded coverage | Deterministic CI group |
| `node scripts/test/claude-sandbox-enforcement-check.mjs` | A real Claude binary enforces the default render and the sandbox-off render | Explicit macOS probe |

The enforcement runner renders settings fresh, drops the hooks, and passes them with `--settings`
and `--setting-sources ""`, so no settings file on the machine takes part. It runs three `claude -p`
turns on Haiku in a throwaway workspace under the home folder:

1. A probe script with no tool allowed on the command line, so it runs only if sandboxed commands
   are auto-allowed. Temp, workspace, scratch folder, and delivery record writes, a chained
   `roborepo delivery follow-up --claim`, a CA bundle read, and `registry.npmjs.org` must succeed; a
   home-folder write, a write elsewhere under `~/.roborepo`, and synthetic `.pem` and `.env` reads
   must fail.
2. `git push` to a bare remote in the home folder, which only an unsandboxed, excluded command can
   write.
3. The same probe with `sandbox-shell` set to `deny`. The home write and credential reads must
   succeed, proving the negative controls can see a leak.

It makes model calls and needs a signed-in Claude. Started from a sandboxed agent shell, `claude -p`
reports "Not logged in"; the runner exits `2` with `unavailable` for that, a missing binary, or a
non-macOS platform. `scripts/test/fixtures/claude-sandbox/coverage.json` records each passing run
with its date, Claude Code version, and controls, and the projection check pins it. The desktop app, piped excluded commands, unlisted hosts, the `ask` bucket of
`sandbox-shell`, the `ask` and `deny` buckets of `reach-allowed-hosts`, `reach-claude-log-upload`,
Linux, and Windows are unverified by the runner. The desktop app was seen to skip ask rules for
sandboxed commands (`rm` ran without a prompt) while `claude -p` honored them, so a headless pass
says nothing about desktop prompts. A headless run cannot tell a denied host from one
that would prompt, since both come back refused. Like the Codex runner, it stays out of CI groups
so a skipped probe cannot imply certification.
