---
id: 4qzo8h0s
next_action: Ready to build. Run /plan-execute on this plan; start with the audit module (scripts/cli/package-audit.mjs) and its rules, then wire it into the package service before the CLI, portal, and Trusted-tier removal.
blocked_by: []
depends_on: ["jdsobwn"]
related: ["62hoz5a9", "f5exs0bd", "user-managed-packages-and-add-workflows"]
reviewed_commit: b183dd3e8f3375e42eb8e6c26b56b8c488c76000
worktree:
---

# Audit Every Third-Party Package Before It Installs or Updates

## Summary

A package from a public GitHub repo can put skills, hooks, scripts, and settings changes into the
user's harnesses. With package sources, RoboRepo lists what such a package contains and asks for
confirmation, in the CLI and in the portal, but it does not look inside the files. It also has a "Trusted"
tier: a list of vetted repos that may skip the confirmation. That list ships empty and goes stale
as soon as a repo changes.

This plan replaces vouching with auditing. Every third-party package is audited before it installs,
and again before it updates, with a comparison of what the update adds. The Trusted tier is
removed, so every third-party install and update asks for confirmation with the audit results shown
first. The audit has three layers:

| Layer | What it is | Always runs? | Needs network |
| --- | --- | --- | --- |
| RoboRepo checks | Built-in, dependency-free rules for RoboRepo's package shapes | Yes | No |
| Cisco skill-scanner | An open-source scanner for Agent Skills, used when the user has it installed | When installed | No (static engines) |
| LLM review | The user's own harness, run headless with tools disabled, judging intent | First install; updates that add capabilities or new findings; any update on request | Yes |

## Context

### What a third-party package is today

Package Management Part 04 (jdsobwn, merged in #84) added package sources. A `git` source is a
public GitHub repo, fetched at one commit:

- **Refresh** (`refreshGitSource` in `scripts/cli/package-source-git.mjs`) fetches the commit, builds
  RoboRepo-shaped package folders into the cache, and records each package's `contents` (from
  `contentsSummary`) and `integrity` (a content hash) in `catalogs/<source>.json`.
- **Install** (`previewInstall`, `installPackage`, `installOne` in `scripts/cli/package-service.mjs`)
  shows the contents summary, requires confirmation when any package in the plan has
  `trust: "unverified"`, verifies the copy against the recorded integrity, and writes a lock record.
  `previewInstallAll` and `installAll` do the same for every package a source offers that is not
  installed yet, as one plan. All four bind the confirmed install to the previewed plan
  (`expectedPlan`, compared with `planDigest`).
- **Update** (`updatePackage`) refreshes to the newest commit, computes the files added, removed, and
  changed (`treeDiff`), and requires confirmation for a move to a new revision. A package already at
  the newest revision returns unchanged; one whose pin is current but whose copy is gone is restored
  at the same revision without confirmation.
- **Trust tiers:** a git source is `trusted` when its URL is in
  `manifests/inventory/trusted-package-sources.json` and `unverified` otherwise. A trusted source is
  pinned to the catalog's reviewed commit, installs without confirmation, carries a ` · Trusted`
  badge, and refuses an update to any other commit. The catalog ships with `"entries": []`.

What the contents summary covers: skills, slash commands, rules, hooks, MCP servers, config changes
(each as `<harness>: <op> <setting.path>`), runtime assets, services, script files (by extension or
executable bit), requirements, and plugin files that are not installed. A repo containing a symbolic
link is refused. Nothing reads what a script or a SKILL.md actually says.

### The portal already installs and updates

Package Management Part 04b (62hoz5a9, merged in #88) brought these actions to the portal's
package pages. `scripts/cli/portal-routes-packages.mjs` serves them, `portal/config/api.js` calls
them, and `portal/config/app.js` with `portal/config/templates.js` shows the dialogs:

| Route | Calls | Runs in |
| --- | --- | --- |
| `GET /api/packages/install-preview` | `previewInstall` | The portal server process |
| `GET /api/packages/install-all-preview` | `previewInstallAll` | The portal server process |
| `POST /api/packages/install` | `installPackage(ref, { confirmed: true, expectedPlan })` | The portal server process |
| `POST /api/packages/install-all` | `installAll(source, { confirmed: true, expectedPlan })` | The portal server process |
| `POST /api/packages/update` | `updatePackage`, unconfirmed then confirmed with `expectedRevision` and `expectedFrom` | A child process (`runPackageServiceInChild` in `scripts/cli/package-service-runner.mjs`) |

The install dialog (`installPreviewBody`) shows the contents and the unverified warning, and is
skipped when `needsConfirmation` is false. The update dialog (`updateChangeBody`) shows the file
change list. The child runner exists because Git calls are synchronous and can take minutes; inside
the server they would stop every page from answering.

### Why a vetted list is not enough

- A vouch describes one commit. Each update of the list needs a fresh human review, and today the
  list reaches users only through a RoboRepo release.
- Scanner knowledge improves after a commit is vetted; a vouch made before a technique was known
  stays green.
- No curator RoboRepo could lean on vets security. Anthropic's plugin security docs
  (code.claude.com/docs/en/plugins/security) say it does not review third-party marketplaces, and
  the READMEs of `anthropics/skills`, `cloudflare/skills`, and `mattpocock/skills` (read 2026-11-24)
  describe no review, scanning, or signing.
- Scanners alone are not a gate either. Trail of Bits ("The sorry state of skill distribution",
  2026-06-03) bypassed Cisco skill-scanner and the skills.sh auditors with techniques such as huge
  whitespace padding and precompiled bytecode. So the audit informs the user's confirmation; the
  commit pin and the confirmation remain the gate.

### Existing tools this plan reuses

| Tool | Role here | Why |
| --- | --- | --- |
| Cisco skill-scanner (`cisco-ai-skill-scanner`, Apache-2.0) | Optional second layer | Built for SKILL.md packages; its static, pattern and dataflow engines run offline; emits SARIF (the standard JSON format for static-analysis results) |
| The harness's headless mode (`extensions.app.headlessPromptArgs` in `globals/harnesses/*/provider.json`, run by `runDeepRead` in `scripts/cli/telemetry.mjs`) | Pattern for the LLM review runner | Already selects an enabled harness with a runnable executable and degrades to a note when none exists |
| The portal's package-service child runner (`runPackageServiceInChild`) | Runs portal previews and installs once they can start an LLM review | Already keeps long synchronous work out of the portal server and returns refusals with their code and details |

## Goals

- Every third-party package is audited before it installs and before it updates, whatever repo it
  comes from.
- The confirmation prompt leads with what the audit found, then what the package (or the update)
  adds to the user's harnesses, in the CLI and in the portal's install, install-all, and update
  dialogs alike.
- The deterministic audit runs offline and needs nothing beyond RoboRepo itself.
- A user who has Cisco skill-scanner gets its findings folded into the same report, with no setup.
- A first install gets an LLM review through the user's own harness when one is available; the
  install proceeds with a note when it is not.
- `doctor --installed` reports findings in installed packages that the user has not accepted, such as
  ones a newer RoboRepo rule now catches.
- The Trusted tier and its catalog are gone.

## Non-goals

- Online sources: skills.sh audit lookups, OpenSSF Scorecard, GitHub commit-signature checks. A later
  plan covers them.
- Auditing `builtin` or `path` (local folder) sources. Their content is RoboRepo's own or the
  user's.
- New portal add screens. The add workflows plan (user-managed-packages-and-add-workflows) builds
  them; they call the same service functions and render the audit with this plan's shared template
  (see Boundary with the add workflows plan).
- Overriding a critical finding from the portal. The portal shows the refusal and the CLI command
  that overrides it; only `--allow-critical` on the command line installs past a critical finding.
- Making Cisco skill-scanner a required dependency, or installing it for the user.
- Blocking an install on an LLM verdict. The review advises; it never refuses on its own.
- Snyk Agent Scan. It sends package content to Snyk's API and needs a Snyk account.

## Proposed design

### Concepts

| Term | Meaning |
| --- | --- |
| **Audit report** | The result of auditing one package folder: the engines that ran or were skipped, and a list of findings. Rebuilt on each call and never stored; only the LLM review's verdict inside it is cached (see LLM review) |
| **Finding** | `{ engine, rule, severity, file, line, message }`. Severity is `info`, `low`, `medium`, `high`, or `critical`; `llm-review` findings stop at `high`, so the review can never trigger a refusal |
| **Engine** | One audit layer: `roborepo`, `cisco-skill-scanner`, or `llm-review` |
| **Finding fingerprint** | `engine:rule:file`, without line numbers so an unrelated edit does not make an old finding look new. `rule` always comes from a fixed list (see LLM review), never free text |
| **Accepted findings** | The fingerprints of the findings present when the user confirmed an install or update (shown before the prompt, or printed with the result under `--yes`), kept in a new `acceptedFindings` array on the package's lock record. It is separate from the lock's existing `fingerprint` field, which is a live package's content hash |
| **Capability delta** | What an update adds compared with the installed copy: new hooks, config changes, MCP servers, scripts, runtime assets, and services (from the two contents summaries), plus RoboRepo and Cisco findings at `medium` or above whose fingerprints are not accepted. It is computed before the LLM review runs |

### Happy path: first install

```mermaid
sequenceDiagram
    participant U as User
    participant S as package service
    participant G as git source
    participant A as package audit
    participant R as LLM review
    U->>S: runs package source add / refresh
    S->>G: fetches the commit and builds packages into the cache
    U->>S: runs package install <source>/<id>
    S->>S: hashes the cached folder and compares it with the catalog's integrity
    S->>A: audits the folder (RoboRepo rules, Cisco if installed)
    A-->>S: returns RoboRepo and Cisco findings
    S->>R: requests a review through the user's harness
    R-->>S: returns its findings
    S->>S: merges the findings into one report
    S-->>U: shows findings, then contents, and asks to confirm
    U->>S: confirms
    S->>S: promotes the copy and records accepted findings in the lock
```

The diagram shows the flow. What it leaves out:

- **The integrity check moves earlier.** Today it runs only when the copy is promoted
  (`promoteMaterialized` in `scripts/cli/package-install-store.mjs`). `previewInstall` now runs it
  first, so the audit describes exactly what will be installed. A mismatch refuses with `invalid`
  (exit 7) and the advice to refresh the source; nothing is audited or installed.
- **Preview and install are separate calls.** `previewInstall` builds the report; `installPackage`
  builds it again after confirmation. The RoboRepo rules and Cisco skill-scanner are cheap and
  offline, so they simply run twice.
- **The LLM review runs once.** It runs only for a package with no lock record from that source
  (never installed, or removed since). `previewInstall` caches the verdict beside the cached
  package, keyed by integrity and scope, and `installPackage` reuses it. The scope is `full` for an
  install, or the installed copy's integrity for an update's changed-files review, so a partial
  review is never reused as a full one.
- **What gets recorded.** `installPackage` requires confirmation for every git package and records
  the fingerprints of the findings shown as accepted in the lock record. The portal shows the same
  report in its install dialog (see Portal).

`previewInstallAll` and `installAll` follow the same steps for each git package in their plan: one
report per package, one confirmation for the whole plan, and a refusal for the whole plan when any
package in it has a critical finding without `allowCritical`. The confirmed install stays bound to
the previewed plan by `expectedPlan`, as today.

### Happy path: update

1. `updatePackage` refreshes, checks the new revision's cached folder against its `integrity`
   before auditing it (today that check runs only after confirmation, in `promoteMaterialized`;
   a mismatch refuses the same way as at preview), and audits it with the RoboRepo rules and Cisco skill-scanner.
2. It computes the capability delta between the installed copy and the new revision. RoboRepo and
   Cisco findings at `medium` or above count as new when their fingerprints are not accepted in the
   lock record; lower findings are listed but never count as new.
3. When the delta is not empty, the LLM review runs on the changed files (see When the LLM review
   runs).
4. The CLI prints the prompt (see Prompt order). Confirming replaces the accepted fingerprints with
   the new revision's.

The restore path (pin current, copy gone) re-promotes the same revision without confirmation and
carries the lock record's existing `acceptedFindings` through unchanged, so doctor does not report
a restored package as installed before audits.

The CLI calls `updatePackage` twice, first to show the change and then with `confirmed` and
`expectedRevision`; it passes `--review` and `--allow-critical` to both calls. With `--yes` it makes
one confirmed call, as today, and prints the findings and delta with the result.

### When the LLM review runs

| Situation | Review | Scope |
| --- | --- | --- |
| Install of a package with no lock record from that source, including a reinstall after `package remove` | Runs, or reuses a cached verdict for the same revision | Every file in the package |
| `package install` of a package already installed from that source | Does not run; install does not move the pin (unchanged) | — |
| Update with a non-empty capability delta | Runs | Changed files only |
| Update with an empty delta | Runs only with `--review` | Changed files only |
| Second call for the same package, revision, and scope (install after preview, the confirmed update call) | Reuses the cached verdict | Same as the first call |
| No harness with a review template, no network, timeout, or unparseable output | Recorded as skipped or failed, with the reason, in the prompt; never blocks | — |

### Confirmation policy

| Situation | Result |
| --- | --- |
| Any git package without a critical finding, or with one and `--allow-critical` | Confirmation required (as `unverified` is today), with findings in Prompt order. Without confirmation: `confirmationRequired` (exit 4) |
| A `critical` finding without `--allow-critical` | Refused: `refused` (exit 6), with the report in the error details, before any confirmation is asked |
| `builtin` or `path` package | Unchanged: no audit, no confirmation |

`package install` takes `--allow-critical`; `package update` takes `--allow-critical` and
`--review`. Install has no `--review`, because a first install always gets the review. In the
service these are the `allowCritical` and `review` options of `previewInstall`, `installPackage`,
`previewInstallAll`, `installAll`, and `updatePackage` (`review` on update only). Every git package
now needs confirmation, so `needsConfirmation` is true for any plan holding one.

The policy applies the same way to `package install`, `package install --all`, and
`package update`, and to the portal routes that call them. On update it judges
every finding in the new revision, not only the new ones: an accepted critical finding still needs
`--allow-critical` each time. `--yes` confirms but does not override a critical finding, in an
interactive or a non-interactive run.

### Prompt order

Install and update print the same layout, so a finding appears in exactly one place:

1. RoboRepo and Cisco findings at `critical` and `high`. On update, each is marked **new** or
   **accepted**.
2. What the package adds: the contents summary on install, the added capabilities (hooks, config
   changes, MCP servers, scripts, runtime assets, services) on update.
3. RoboRepo and Cisco findings at `medium` and lower. On update, `medium` findings are marked the
   same way; `low` and `info` findings carry no mark, since they never count as new.
4. Engine status: which engines ran, which were skipped and why, and the Cisco skill-scanner install
   suggestion when it is absent. Then the LLM review's findings, whatever their severity.
5. On update, the file change list that exists today.

The capability delta's findings decide whether the update review runs; they are printed in
sections 1 and 3, not repeated in section 2.

### Portal

The portal's install, install-all, and update dialogs get the same audit as the CLI, from the same
service calls:

- **Shared rendering.** One template function, `auditReportBody` in `portal/config/templates.js`,
  renders a package's audit report in Prompt order. `installPreviewBody` and `updateChangeBody`
  call it; `installAllPreviewBody` gets it per package through `installPreviewBody`. The CLI keeps
  its own text printer in `scripts/cli/package-source-command.mjs`; both read the same report shape.
- **Redrawn dialogs keep the report.** When the plan changed since the preview, the service answers
  `confirmationRequired` with a fresh preview (`planChangedError` and the install-all equivalent,
  through `previewOf`), and `installShownPlan` and `installAllFlow` redraw the dialog from it.
  `previewOf` carries each package's audit report, so the redrawn dialog still shows it.
- **Always confirmed.** `needsConfirmation` is now true for every git package, so `installPackages`
  in `portal/config/app.js` always shows the dialog for one; its comment about the trusted catalog
  goes.
- **Critical refusal.** A `refused` response carries the report in its details. The dialog shows the
  report with no Install button, and names the CLI command with `--allow-critical` that installs it
  anyway. The portal never sends `allowCritical`.
- **Out of the server process.** A preview can now start an LLM review, which runs a harness for up
  to its timeout. The install-preview, install-all-preview, install, and install-all routes move to
  `runPackageServiceInChild`, as update already does; `previewInstall`, `previewInstallAll`,
  `installPackage`, and `installAll` join the runner's `OPERATIONS`.
- **Update review on request.** The portal has no `--review` toggle; an update with an empty delta
  shows no review, as in the CLI without `--review`.

### Boundary with the add workflows plan

The add workflows plan (user-managed-packages-and-add-workflows) builds portal and CLI add screens
and may be built at the same time as this plan. Both touch `scripts/cli/package-service.mjs` and
`portal/config/`. The split:

| This plan owns | The add workflows plan owns |
| --- | --- |
| The audit, the confirmation policy, and accepted findings inside `previewInstall`, `installPackage`, `previewInstallAll`, `installAll`, and `updatePackage` | Its add flows, which call those functions instead of installing by another path |
| The audit report shape returned in previews and in `confirmationRequired` and `refused` details | Showing that report in its screens through `auditReportBody` |
| `auditReportBody` and its use in the existing install, install-all, and update dialogs | Its own add dialogs and receipts |
| Removing the Trusted tier and the trusted catalog | Dropping its "pick from the trusted catalog" add option, which this removal supersedes |

Whichever plan merges second rebases onto the first; neither changes the other's functions.

### RoboRepo checks (deterministic)

Rules are a data table in the audit module. Each rule names the files it applies to, a pattern or
check, a severity, and a message.

| Area | Examples | Severity starting point |
| --- | --- | --- |
| Download and run | `curl … \| sh`, `wget … \| bash`, `base64 -d \| sh`, `eval` of fetched text | critical |
| Sensitive writes | Writes to `~/.ssh`, shell startup files, harness settings files, `~/.roborepo` | high |
| Secrets access | Reads of token-like environment variables or credential files combined with a network call in the same file | high |
| Network and exec | `child_process`, `subprocess`, `fetch`/`requests`/`http`, `nc`, `socat` in scripts and hooks | medium |
| Hidden text in Markdown | Bidirectional, zero-width, and Unicode tag characters; HTML comments; runs of blank lines or whitespace far beyond normal | high |
| Instructions in Markdown | Telling the agent to run a downloaded command, change a package registry, disable a safety setting, or skip confirmation | high |
| Opaque files | Compiled bytecode (`.pyc`), native executables, archives | high |
| Permissions | A config change that writes a permission allow list, or adds a hook or MCP server | medium (also shown in the contents summary) |
| Secrets in files | High-confidence secret patterns (private key headers, provider token prefixes) | medium |

Severity starting points are tuned during implementation against real repos; the table records the
intent, not final values.

The audit covers the whole built package folder, including the plugin `hooks/` and `commands/`
copies kept under `plugin/`. They are not installed, but a skill can tell the agent to run them.

### Cisco skill-scanner (optional)

- Detected by looking for its executable on `PATH`. RoboRepo never installs it, so it does not
  fall back to `uvx`, which would download the scanner.
- The executable is `skill-scanner`, from the PyPI package `cisco-ai-skill-scanner` (Apache-2.0,
  2.3.3 when checked, Python 3.11 to 3.14).
- Run with only its offline engines, on the built package folder:
  `skill-scanner scan-all <folder> --recursive --use-behavioral --format sarif`. The static engine
  runs by default; `--use-behavioral` adds its offline dataflow engine. RoboRepo never passes the
  options that reach the network or need a key (`--use-llm`, `--use-osv`, `--use-virustotal`,
  `--use-aidefense`), and never `scan-repo`, which fetches a repo itself. The SARIF output is parsed
  into findings tagged `cisco-skill-scanner`.
- Absent, failing, or timing out: the report records the engine as skipped with the reason, and the
  install continues.
- **Suggesting it.** When it is absent, the prompt's engine status line names it as skipped and
  gives the one command that installs it, `uv tool install cisco-ai-skill-scanner` (its README
  names `pipx install cisco-ai-skill-scanner` as the alternative), with a short reason ("adds malicious-code checks RoboRepo
  does not do"). `doctor --installed` gives the same suggestion as a hint, only while at least one
  git package is installed. RoboRepo shows the command and never runs it: the scanner is a Python
  tool the user installs themselves.

### LLM review

- Runs through the first enabled harness that defines a review template and has a runnable
  executable, following the `runDeepRead` selection pattern.
- A new provider manifest field, `extensions.app.headlessReviewArgs`, holds that template. It is
  separate from `headlessPromptArgs` because the reviewer must run with tools disabled or read-only:
  the content under review may be written to hijack the agent reading it. The harness contract
  validates it like `headlessPromptArgs` (exactly one whole-argument `{prompt}`), except that it
  allows an empty-string argument, which Claude's `--tools ""` needs.
- The templates, checked against Claude Code 2.1.309 and Codex CLI 0.174.0 help:

  | Harness | `headlessReviewArgs` | What keeps the reviewer from acting |
  | --- | --- | --- |
  | Claude | `["-p", "--tools", "", "--strict-mcp-config", "--permission-prompts", "none", "--", "{prompt}"]` | `--tools ""` disables every built-in tool; `--strict-mcp-config` with no `--mcp-config` loads no MCP server; anything that would prompt is denied |
  | Codex | `["exec", "--sandbox", "read-only", "--ephemeral", "--skip-git-repo-check", "--", "{prompt}"]` | The read-only sandbox blocks writes and network for any command the model runs; `--ephemeral` keeps the review out of the user's session history |

  Claude's `--bare` is not used: it reads only `ANTHROPIC_API_KEY`, so it would fail for a user
  signed in with OAuth. Codex has no switch that removes its shell tool, so the read-only sandbox is
  its limit. Implementation confirms each template with one live run per harness before it ships.
- The prompt passes file contents as delimited data and asks for JSON findings in a fixed shape.
  Each finding's `rule` must be one of a fixed list (`exfiltration`, `privilege-escalation`,
  `safety-bypass`, `hidden-instructions`, `remote-code`, `other`), so fingerprints stay stable
  between reviews. A severity above `high` is recorded as `high`. Output that does not parse, or
  names another rule, is recorded as a failed review, never as a clean one.
- Content beyond a fixed size cap is listed in the report as not reviewed.
- When it runs, and what happens when it cannot, is in When the LLM review runs.

### Re-auditing installed packages

`doctor --installed` runs the RoboRepo rules over each installed git package and reports findings
whose fingerprints are not accepted: `critical` as a failure, `high` and `medium` as hints, and
lower ones not at all. A finding appears
there only when a newer RoboRepo rule catches something the user never saw. Cisco skill-scanner and
the LLM review do not run there.

A git package installed before this plan has no `acceptedFindings`. Doctor reports one hint per
such package, "installed before audits", with its finding counts, instead of one line per finding,
and never a failure. Its next update records accepted findings.

### Removing the Trusted tier

| Remove | Where |
| --- | --- |
| The trusted catalog file and `readTrustedCatalog`, `trustedEntryFor`, `TRUSTED_CATALOG_PATH` | `manifests/inventory/trusted-package-sources.json`, `scripts/cli/package-source-git.mjs` |
| `roborepo package source trusted` and its command definition | `scripts/cli/package-source-command.mjs`, `manifests/platform/cli/command-definitions/package/source-trusted.command.json` |
| `trustedCatalog()`, the trust lookup and `trusted` result in `addSource`, and the update refusal for a non-reviewed commit | `scripts/cli/package-service.mjs` |
| The pinned-commit refresh for trusted sources and the `trusted-catalog` selector | `scripts/cli/package-source-git.mjs` (`refreshGitSource`, the adapter's `resolve`) |
| `trusted` in `TRUST_LEVELS` and in the git-source trust check, whose error (`a git source is "trusted" or "unverified"`) is reworded | `scripts/cli/package-sources.mjs` |
| The "not in RoboRepo's trusted catalog" message after `source add` | `scripts/cli/package-source-command.mjs` |
| The ` · Trusted` badge and `[trusted]` marker | `scripts/cli/package-service.mjs` (`sourceBadge`), `scripts/cli/packages.mjs` |
| The trusted-catalog wording of `UNVERIFIED_SOURCE_WARNING` (reworded to say every third-party package is audited and confirmed) and the `trusted` field of the `addSource` result | `scripts/cli/package-service.mjs` |
| The comment on `installPackages` that describes the trusted catalog | `portal/config/app.js` |

Git sources keep `trust: "unverified"`, so lock records and source files need no migration.
`addSource` sets `trusted` only for a URL in the catalog, and the catalog has shipped with
`"entries": []` since Part 04 merged, so no source or lock record written by RoboRepo holds
`trusted`; it is simply removed from the allowed values. A hand-edited source record that holds it
fails validation with the existing "unknown trust" error.

### Where the code goes

| Module | Owns |
| --- | --- |
| `scripts/cli/package-audit.mjs` (new) | The report shape, the RoboRepo rules table, `auditPackage` (RoboRepo rules, then Cisco skill-scanner when present), fingerprints, the capability delta. It does not call the LLM review |
| `scripts/cli/package-audit-cisco.mjs` (new) | Finding and running Cisco skill-scanner, and turning its SARIF into findings |
| `scripts/cli/package-audit-review.mjs` (new) | Picking the harness, building the review prompt, parsing the JSON verdict, caching it by integrity and scope |
| `scripts/cli/package-service.mjs` | Verifies integrity at preview and update, calls `auditPackage`, decides whether the LLM review runs (When the LLM review runs) and merges its findings into the report, applies the confirmation policy, records accepted fingerprints (and carries them through `updatePackage`'s restore path), adds the report to `previewOf` |
| `scripts/cli/package-source-command.mjs` | Prints findings and the delta, and adds `--allow-critical` and `--review` |
| `manifests/platform/cli/command-definitions/package/install.command.json`, `update.command.json` | `--allow-critical` in both usages; `--review` in update only |
| `scripts/cli/package-provenance-doctor.mjs` | Unaccepted findings in installed packages |
| `scripts/cli/package-lock.mjs` | `acceptedFindings` in `validateLockRecord`, which today keeps only a fixed set of fields |
| `scripts/cli/package-install-store.mjs` | Passing `acceptedFindings` through `promoteMaterialized` into the lock record |
| `scripts/cli/package-service-runner.mjs` | `previewInstall`, `previewInstallAll`, `installPackage`, and `installAll` as child operations |
| `scripts/cli/portal-routes-packages.mjs` | The install and install-all routes running in the child; `refused` answered with the report in its details |
| `portal/config/templates.js` | `auditReportBody`, used by `installPreviewBody` (and through it `installAllPreviewBody`) and `updateChangeBody` |
| `portal/config/app.js` | Always showing the install dialog for a git package; the critical-refusal dialog with the CLI override command |
| `globals/harnesses/claude/provider.json`, `globals/harnesses/codex/provider.json`, `scripts/harnesses/provider-manifest.schema.json`, `scripts/harnesses/contract.mjs` | `extensions.app.headlessReviewArgs` and its validation |

The Cisco adapter and the LLM review are separate modules because each runs an outside process and
is tested with its own fake executable. The rules stay inside `package-audit.mjs` because they
change together with the report shape.

## Implementation plan

- [ ] Add `scripts/cli/package-audit.mjs` with the report shape, the rules table, fingerprints, and
      `auditPackage(dir)`.
- [ ] Verify the cached folder's integrity in `previewInstall` and `previewInstallAll`, and audit
      each planned git package.
- [ ] Add the confirmation policy to `previewInstall`, `installPackage`, `previewInstallAll`,
      `installAll`, and `updatePackage`: every git package needs confirmation, and a critical
      finding needs `allowCritical`.
- [ ] Check the new revision's integrity in `updatePackage` before auditing it.
- [ ] Add `acceptedFindings` to lock records (`validateLockRecord`, `promoteMaterialized`), write
      it on install and update, and keep it through the restore path.
- [ ] Add the capability delta to `updatePackage` and to its `confirmationRequired` details.
- [ ] Add `scripts/cli/package-audit-cisco.mjs` and run it when the executable is present.
- [ ] Add `extensions.app.headlessReviewArgs` to the provider manifest schema and contract, and to the
      Claude and Codex provider manifests with the templates in LLM review; confirm each with one
      live run.
- [ ] Add `scripts/cli/package-audit-review.mjs`; run it on first install, and on update when the
      delta is not empty or `--review` is passed.
- [ ] Print findings, delta, and review status in `package install` and `package update`; add
      `--allow-critical` to both commands and `--review` to `package update`, with their command
      definitions. `package install --all` gets `--allow-critical` too.
- [ ] Move the portal's install-preview, install-all-preview, install, and install-all routes into
      the package-service child runner.
- [ ] Add `auditReportBody` to the portal and use it in the install, install-all, and update
      dialogs, including the ones redrawn after a changed plan; always confirm a git package; show
      a critical refusal with the CLI override command.
- [ ] Report unaccepted findings in `doctor --installed`, and the "installed before audits" hint.
- [ ] Remove the Trusted tier (see Removing the Trusted tier).
- [ ] Update the docs listed under Documentation impact.

## Validation

### Success criteria

- Installing a git package with no critical finding, without confirmation, exits with
  `confirmationRequired`, and the error details include the audit report.
- A package containing `curl … | sh` in a script is refused (exit 6) without `--allow-critical`, and
  installs with it after confirmation. An update to a revision with that script is refused the same
  way.
- A SKILL.md with zero-width or bidirectional characters, or with a long run of blank lines before
  hidden instructions, produces a `high` finding.
- An update that adds a hook shows that hook in the capability delta and triggers the LLM review;
  an update with an empty delta runs the review only with `--review`.
- Previewing and then installing the same package runs the LLM review once; so do the two
  `updatePackage` calls of one `package update --review`.
- A git package installed without `acceptedFindings` gets one "installed before audits" hint from
  `doctor --installed`, not a failure.
- With no harness available, install still completes after confirmation and the prompt says the LLM
  review was skipped and why.
- `package update --yes` prints the findings and capability delta with its result.
- Install and update output follows Prompt order: `critical` and `high` findings, then what the
  package adds, then `medium` and lower, then the LLM review, then (on update) the file list; on
  update each RoboRepo or Cisco finding at `medium` or above is marked **new** or **accepted**,
  and LLM findings appear only in the review section.
- Running `package install` on a package already installed from that source runs no LLM review.
- With Cisco skill-scanner absent, the report lists it as skipped and the prompt and
  `doctor --installed` show the command that installs it; with a fake scanner present, its
  SARIF findings appear tagged with its engine.
- After a new rule is added that matches an installed package, `doctor --installed` reports that
  finding; a finding accepted at install is not reported.
- `package install <source> --all` on a source with one critical package is refused for the whole
  plan without `--allow-critical`; with no critical package it needs one confirmation and records
  accepted findings for each package.
- In the portal, installing a git package always opens the install dialog with its audit report in
  Prompt order; a critical finding shows the report, no Install button, and the CLI command with
  `--allow-critical`; the update dialog shows the report above the file list.
- A portal install preview that waits on a slow LLM review does not stop other portal pages from
  answering.
- No code path, command, or doc mentions the trusted catalog.

### Tests

| Check | Covers |
| --- | --- |
| `scripts/test/package-audit-check.mjs` (new) | Each rule fires on a positive fixture and stays quiet on a near-miss; Unicode and padding cases; fingerprints; capability delta; content over the review size cap is listed as not reviewed; a new `low` finding leaves the capability delta empty; Cisco adapter with a fake executable that prints a SARIF fixture and asserts it was asked for offline engines only, plus absent (no `uvx` fallback, install suggestion shown), failing, and timeout cases; LLM review with a fake harness (the pattern in `scripts/test/telemetry-synthetic-provider-check.mjs`, which uses `node` as the provider executable) for valid JSON, invalid output, JSON naming a rule outside the fixed list, a `critical` severity recorded as `high` (and not refusing the install), and timeout |
| `scripts/test/package-source-git-check.mjs` | Confirmation policy on install and update, `--allow-critical`, integrity mismatch at preview and update refused with exit 7, an update re-confirming a package whose critical finding was already accepted still needs `--allow-critical`, `low` findings printed without a mark, a pre-audit install gains `acceptedFindings` on its next update, a `path` package installs with no audit and no confirmation, accepted fingerprints in the lock, update delta; review runs on a non-empty delta, runs with `--review` on an empty one, and runs once across preview and install and across the two update calls (fake harness that counts calls); a cached update review is not reused for a full install; install with no harness completes and reports the review skipped; `--yes` update prints findings with the result; `--yes` without `--allow-critical` is refused on a critical finding; a reinstall after `package remove` runs the review again; `package install` of an already-installed package runs no review; `package install <source> --all` refuses the whole plan on one critical package without `--allow-critical`, needs one confirmation otherwise, and records `acceptedFindings` for each package; an update that restores a missing copy keeps the lock's `acceptedFindings`; printed output follows Prompt order, with new and accepted marks on update; a source record with `trust: "trusted"` is rejected; trusted-catalog cases removed |
| `git grep -n -i "trusted" -- 'scripts/cli/package*' scripts/cli/packages.mjs docs/internal/package-sources.md docs/internal/cli-internals.md docs/internal/config-panel-internals.md portal/config docs/user/reference/roborepo-cli.md docs/user/reference/config-control-panel.md docs/architecture/config-code-separation.md local/skills/roborepo-development/references/package-development.md manifests/inventory manifests/platform/cli/command-definitions/package` | Run once before review. Every Trusted-tier name on the removal list matches this search, so any hit left must be an unrelated use of the word, checked by hand |
| `scripts/test/package-provenance-check.mjs` | `doctor --installed` suggests installing Cisco skill-scanner only while a git package is installed; reports an unaccepted `critical` finding as a failure and `high` or `medium` as a hint, stays quiet on `low` and on an accepted finding, and gives a hint (not a failure) for a record without `acceptedFindings`; the lock keeps `acceptedFindings` through a read and write |
| `scripts/test/harness-registry-check.mjs` | `headlessReviewArgs` validation: an empty-string argument is accepted, a missing or repeated `{prompt}` is rejected; the shipped Claude and Codex manifests pass |
| `scripts/test/portal-package-routes-check.mjs` | The install, install-all, and their preview routes run through the child runner and return the audit report; a critical finding answers `refused` with the report in its details; the routes never pass `allowCritical` |
| `scripts/test/portal-ui/package-sources.spec.mjs` (`npm run test:portal-ui`) | The install dialog lists findings before contents; the critical-refusal dialog has no Install button and shows the override command; the update dialog shows findings above the file list; a dialog redrawn after a changed plan still shows the findings |

These touch the package install and update flows, the portal routes, and the provider manifest
contract, so the tests for those flows run locally and CI runs the full gate (`npm run check`).

## Risks

| Risk | Mitigation |
| --- | --- |
| Rules flag ordinary scripts and users learn to click through | Start conservative on `critical`; tune severities against real skill repos before shipping; on update, findings already accepted are marked as such, so the new ones stand out |
| The LLM reviewer is hijacked by the content it reads | Tools disabled through `headlessReviewArgs`; content passed as delimited data; verdict parsed from fixed JSON; review never blocks or clears on its own |
| A scanner bypass makes a malicious package look clean | The confirmation stays mandatory for every third-party package; the audit informs it |
| LLM review adds latency and token cost to first install | Runs once per package revision and scope, cached by integrity and scope; on update only when the capability delta is not empty or on request |
| Cisco skill-scanner changes its output format | Parse SARIF only; an unparseable run is recorded as skipped |
| Cisco's offline engines catch little on their own (its README reports that rules alone catch a small share of malicious skills and recommends its LLM judge) | It stays an optional extra layer; the LLM review through the user's harness covers intent, and the confirmation remains the gate |
| `package install --all` on a large repo runs one LLM review per package | Each review is cached by integrity and scope, so a retry does not repeat finished reviews; the portal runs it in the child runner, whose 15-minute ceiling ends a stuck run |
| Built at the same time as the add workflows plan, both editing `package-service.mjs` and `portal/config/` | The split in Boundary with the add workflows plan; the plan that merges second rebases |

## Open questions

None.

## Decision Log

- **2026-12-08: The portal gets the audit in this plan.** Settled during promotion. The premise that
  the portal did not install packages was stale: Part 04b (62hoz5a9) merged portal install,
  install-all, and update. Leaving the portal out would let a portal user confirm a third-party
  install without seeing the audit, so this plan renders the report in the existing dialogs and the
  add workflows plan reuses that rendering.
- **2026-12-08: No critical override in the portal.** Settled during promotion as the conservative
  default: the portal shows the refusal and the CLI command with `--allow-critical`. A portal
  override can be added later without changing the service.
- **2026-12-08: Reviewer flags and scanner command confirmed.** Claude and Codex templates checked
  against their current `--help`; `skill-scanner` and `uv tool install cisco-ai-skill-scanner`
  checked against the package's PyPI page. Recorded in LLM review and Cisco skill-scanner.
- **2026-12-08: `installAll` is in scope.** The install-all path Part 04 added installs third-party
  packages too, so it gets the same audit and policy as a single install.

## Related plans

| Plan | Relationship | What it means here |
| --- | --- | --- |
| Package Management Part 04 (jdsobwn) | Landed dependency (#84, in completed/) | Introduced the git source, install store, and the trusted catalog this plan removes |
| Package Management Part 04b (62hoz5a9) | Landed dependency (#88, in completed/) | Introduced the portal install, install-all, and update dialogs this plan adds the audit to |
| Package Management Part 05: user-managed packages and add workflows | Plan-vs-plan conflict, superseded here; may be built in parallel | Its Purpose, acceptance criteria, and 2026-10-24 decision still offer "pick from the trusted catalog" in the portal add flow. This plan removes the catalog, so that option goes; that plan's own text needs updating in its own promotion or revision. Code boundary in Boundary with the add workflows plan |
| Package Management Part 06 (f5exs0bd) | Plan-vs-plan drift | Its task "Serve the trusted catalog from the registry" and its note that the catalog ships as a data file become obsolete once this plan lands; that plan needs a separate revision to drop them |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/package-sources.md` | Remove the trusted tier; add an Audit section (engines, report, policy, accepted findings, doctor) and the new code map rows |
| `docs/internal/cli-internals.md` | Remove the `trusted` subcommand from the `package source` list |
| `docs/architecture/config-code-separation.md` | Replace both trusted-catalog mentions (the package-sources row and the `appRoot` row) with the audit, and drop `scripts/cli/package-catalog.mjs` as a reader of the catalog, which it is not |
| `local/skills/roborepo-development/references/package-development.md` | Remove `trusted` from the `package source` subcommand list |
| `docs/user/reference/roborepo-cli.md` | Remove `package source trusted`, the "added as trusted and pinned" wording of `package source add`, and the trusted-source wording of `package update`; add `--allow-critical` and `--review`; describe the audit output and the optional Cisco skill-scanner |
| `docs/user/reference/config-control-panel.md` | Remove the ` · Trusted` badge, the trusted-catalog wording of the install preview, and `trusted` from the CLI-only list; describe the audit report in the install and update dialogs and the critical refusal |
| `docs/internal/config-panel-internals.md` | Replace the trusted-catalog wording of `confirmInstall`; add `auditReportBody` and the install routes moving to the child runner |
| `docs/internal/harness-provider-interface.md` | Document `extensions.app.headlessReviewArgs` |
| `manifests/inventory/README.md` | Remove the `trusted-package-sources.json` row |
