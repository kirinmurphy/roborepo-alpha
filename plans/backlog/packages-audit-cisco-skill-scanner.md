---
id: 2jo35cbq
next_action: Waiting on the third-party package audit plan (4qzo8h0s) to land; once it has, run /plan-promote on this plan to check it against the audit module as built.
blocked_by: []
depends_on: ["4qzo8h0s"]
related: ["user-managed-packages-and-add-workflows"]
reviewed_commit: 9f90f0ca097a30f5d75d9071c923e6b6f5262a3e
worktree:
---

# Add Cisco Skill-Scanner as an Optional Extra Package Audit

## Summary

The third-party package audit (plan 4qzo8h0s, "Audit Every Third-Party Package Before It Installs
or Updates") checks every package from a public GitHub repo with RoboRepo's own rules and an LLM
review before it installs or updates. This follow-up adds a third, optional layer: Cisco
skill-scanner, an open-source scanner built for Agent Skills. When the scanner is on the user's
`PATH`, RoboRepo runs its offline engines on the package and folds the findings into the same audit
report. When it is not, RoboRepo offers once, at the moment it would first help, to install it
with a pinned version. A user who declines is never asked again.

The scanner is an extra layer, never the core: the audit and the user's confirmation work the same
without it.

## Context

### What the audit plan provides

This plan builds on the audit plan and cannot start before it lands. That plan defines:

| Piece | What this plan uses it for |
| --- | --- |
| `scripts/cli/package-audit.mjs` and its audit report | The report this plan adds an engine and findings to |
| Finding shape `{ engine, rule, severity, file, line, message }` and fingerprint `engine:rule:file` | The shape Cisco findings are converted into |
| Engine status in the report (ran, or skipped with a reason) | Where an absent, failed, or timed-out scanner is recorded |
| Prompt order (critical and high findings, then what the package adds, then medium and lower, then engine status and the LLM review, then the update's file list) | Where Cisco findings and the scanner's status appear |
| Confirmation policy, accepted findings, capability delta | Rules Cisco findings follow like RoboRepo's own |
| `auditReportBody` in `portal/config/templates.js` | Renders Cisco findings in the portal with no change |
| `doctor --installed` audit hints in `scripts/cli/package-provenance-doctor.mjs` | Where the "scanner not installed" hint goes |

The audit plan deliberately leaves Cisco skill-scanner out. Its Decision Log records the user's
2026-12-08 decision to move the scanner to this separate, unprioritized plan.

### Cisco skill-scanner

Checked 2026-12-08 against its PyPI page:

| Fact | Value |
| --- | --- |
| PyPI package | `cisco-ai-skill-scanner` |
| License | Apache-2.0 |
| Latest version | 2.3.3 |
| Executable | `skill-scanner` |
| Python | 3.11 to 3.14 |
| Install commands its README suggests | `uv tool install cisco-ai-skill-scanner`, `pipx install cisco-ai-skill-scanner` |
| Output format used here | SARIF, the standard JSON format for static-analysis results |

### Why it is optional

- **It is a Python tool.** RoboRepo is Node and aims to run on any OS without asking for a second
  language runtime. A required Python dependency would break that.
- **Installing it is itself a supply-chain risk.** Every tool RoboRepo installs is code from
  outside, so the install is pinned to one reviewed version, never "latest".
- **It catches only part of the problem.** Its own README says its offline rules alone catch only a
  small share of malicious skills, and Trail of Bits bypassed it with techniques such as huge
  whitespace padding (cited in the audit plan). It adds evidence to the user's confirmation; it
  never replaces it.

### Where the code goes today

| File | Today | This plan |
| --- | --- | --- |
| `scripts/cli/package-audit.mjs` | Does not exist yet; the audit plan adds it | Calls the Cisco engine when it runs the audit |
| `scripts/cli/package-audit-cisco.mjs` | Does not exist | New: detect, run, parse, and the install offer's state |
| `scripts/cli/package-source-command.mjs` | `package source add` and `package install` commands; has `interactive(flags)`, and `confirm()`, which calls `confirmYesNo` from `scripts/cli/prompts.mjs` with a default of no | Asks the one-time question through `confirmYesNo` with a default of yes, since `confirm()` would ask `[y/N]` |
| `portal/config/panels.js` (`createAddSourceDialog`), `portal/config/templates.js`, `portal/config/app.js` | The add-source and install dialogs | Show the offer as a checkbox |
| `scripts/cli/portal-routes-packages.mjs` | Serves add-source (git sources through `runPackageServiceInChild`) and install routes (in the server process today; the audit plan moves them into the child runner) | Passes the checkbox answer through |
| `scripts/cli/package-provenance-doctor.mjs` | `doctor --installed` package findings as `fail` or `hint` | Adds the scanner hint |

## Goals

- A user with `skill-scanner` on `PATH` gets its findings in every third-party audit, with no setup.
- The scanner never reaches the network and never runs anything RoboRepo did not choose.
- A user without it is asked once, at the first moment it would help, whether to install it, with
  "yes" as the default.
- The install is pinned and goes only through `uv` or `pipx`.
- An absent, broken, or slow scanner never blocks an install or update.

## Non-goals

- Making the scanner required, or installing it without asking.
- Installing Python, `uv`, or `pipx`.
- Falling back to `uvx`, which downloads and runs the scanner on the spot.
- The scanner's online engines (`--use-llm`, `--use-osv`, `--use-virustotal`, `--use-aidefense`) and
  its `scan-repo` command, which fetches a repo itself.
- Running the scanner in `doctor --installed`; doctor re-audits with RoboRepo's rules only, as the
  audit plan defines.
- Updating an installed scanner. Moving the pin to a new version is a RoboRepo change that ships
  in a release.

## Proposed design

### Running the scanner

When the audit runs, `package-audit.mjs` asks `package-audit-cisco.mjs` for Cisco findings:

1. **Detect.** Look up `skill-scanner` on `PATH`. Not found: record the engine
   `cisco-skill-scanner` as skipped, "not installed", and stop.
2. **Run.** Start
   `skill-scanner scan-all <built package folder> --recursive --use-behavioral --format sarif`
   with an argument array (no shell), a fixed timeout, and output captured. `--use-behavioral` adds
   the offline dataflow engine; the static engine runs by default. The argument list is a constant,
   so no code path can add an online option.
3. **Parse.** Read the SARIF output into findings tagged with the engine `cisco-skill-scanner`. The
   SARIF `ruleId` is the finding's `rule`, the first location gives `file` (relative to the package
   folder) and `line`, and the result's severity maps onto the audit's `info`-to-`critical` scale.
   The exact mapping is fixed against a fixture captured from a real run of the pinned version.
4. **Fail soft.** A non-zero exit with no SARIF, a timeout, or output that does not parse records
   the engine as skipped with the reason. The install or update continues.

Cisco findings then follow the audit plan's rules exactly as RoboRepo findings do: they appear in
Prompt order, count toward the capability delta at `medium` or above, are fingerprinted and
accepted on confirm, and a `critical` one is refused without `--allow-critical`.

### Offering the install once

The normal case: the user adds a GitHub source or installs a third-party package for the first
time, has no scanner, and is in a terminal.

```mermaid
sequenceDiagram
    participant U as User
    participant C as package command
    participant T as uv
    participant A as package audit
    U->>C: runs package source add, or package install, for a third-party package
    C->>C: finds no skill-scanner on PATH and no recorded answer
    C->>U: asks "Install Cisco skill-scanner for extra checks? [Y/n]"
    U->>C: answers yes (or presses Enter)
    C->>T: runs uv tool install cisco-ai-skill-scanner==2.3.3
    T-->>C: reports the install finished
    C->>C: records the answer as accepted and finds skill-scanner on PATH
    C->>A: audits the package, now with the scanner
```

Every other case:

| Situation | What happens | Answer recorded |
| --- | --- | --- |
| `skill-scanner` already on `PATH` | No question; the audit runs it | Nothing |
| Offer already answered | No question; engine status says the scanner was skipped | Unchanged |
| Not interactive: `--json`, `--yes`, or no terminal | No question; engine status says skipped | Nothing |
| User answers no | No install | `declined` |
| Yes, no `uv` but `pipx` on `PATH` | Runs `pipx install cisco-ai-skill-scanner==2.3.3` | `accepted` |
| Yes, neither `uv` nor `pipx` | Prints the pinned `uv tool install` command to run later | `accepted` |
| Yes, the install fails, or succeeds but `skill-scanner` is still not on `PATH` | Prints why, and the fix (see below); the audit runs without the scanner | `accepted` |

Details:

- **When it asks.** The question comes before the preview's audit, so a yes covers the package the
  user is installing right now. `package source add`, `package install`, and
  `package install <source> --all` ask; `package update` does not, because the package was already
  installed.
- **One answer ends the offer.** Yes or no, the answer is recorded and the question never returns.
  `accepted` means the user said yes, not that the scanner is installed. A yes whose install fails
  prints the error and the command and is recorded too, so a broken
  Python setup does not turn into a question on every install. From then on, the engine status
  line and the doctor hint carry the suggestion.
- **The record.** A small JSON file under the RoboRepo state root (`STATE_ROOT`),
  `package-audit/cisco-scanner-offer.json`, holding `{ answer: "declined" | "accepted", at }`. It
  is per machine, like the scanner itself.
- **The pin.** One constant in `package-audit-cisco.mjs` holds the version, so the install
  command, the printed command, and the tests read the same value. Moving it is a reviewed change.
- **No Python download.** `uv` downloads its own Python when none fits. The install passes uv's
  option that forbids Python downloads (confirm its exact name against `uv tool install --help`
  during implementation), so a machine without Python 3.11 or newer fails with uv's message
  instead of gaining a Python. `pipx` uses the Python it already has.
- **Not on `PATH` after install.** `uv` and `pipx` put executables in their own folder, which may
  not be on `PATH`. When the scanner is still missing after a successful install, RoboRepo prints
  that folder and the tool's own fix (`uv tool update-shell` or `pipx ensurepath`). It does not edit
  shell startup files.

### Portal

The portal asks the same question as a checkbox, "Install Cisco skill-scanner for extra checks",
ticked by default:

- It appears in the add-source dialog for a GitHub location and in the install dialog for a
  third-party package, only while the offer is unanswered and the scanner is absent.
- The dialog's request carries the checkbox value. The route records the answer (unticked is
  declined) and, when ticked, runs the scanner install before the add or install itself. Both run
  in the package service's child runner: git add-source runs there today, and the audit plan moves
  the install routes there.
- Installing when neither `uv` nor `pipx` exists shows the command in the dialog's result.

### Doctor hint

`doctor --installed` adds one hint while at least one git package is installed and `skill-scanner`
is not on `PATH`: the scanner is not installed, with the pinned `uv tool install` command. The hint
shows whatever the recorded answer is, because doctor is a place the user chose to look.

## Implementation plan

- [ ] Add `scripts/cli/package-audit-cisco.mjs`: the pinned version, detection on `PATH`, the fixed
      `scan-all` argument list with a timeout, SARIF parsing into audit findings, and skipped
      results with reasons.
- [ ] Call it from `auditPackage` in `scripts/cli/package-audit.mjs` and record its engine status.
- [ ] Capture a SARIF fixture from a real run of the pinned version on a sample package, and fix the
      severity mapping against it.
- [ ] Add the offer state (read, record) and the pinned install through `uv` or `pipx` to
      `package-audit-cisco.mjs`, with uv's no-Python-download option confirmed against its help.
- [ ] Ask the one-time question in `package source add`, `package install`, and
      `package install --all` in `scripts/cli/package-source-command.mjs`, interactive runs only.
- [ ] Add the checkbox to the portal add-source and install dialogs, and carry its value through
      `scripts/cli/portal-routes-packages.mjs` into the child runner.
- [ ] Add the scanner hint to `scripts/cli/package-provenance-doctor.mjs`.
- [ ] Update the docs listed under Documentation impact.

## Validation

### Success criteria

- With a fake `skill-scanner` on `PATH` that prints a SARIF fixture, `package install` of a git
  package shows the fixture's findings tagged `cisco-skill-scanner`, in Prompt order.
- The fake scanner records its arguments; they are exactly
  `scan-all <folder> --recursive --use-behavioral --format sarif`, with no online option.
- A critical Cisco finding is refused without `--allow-critical`, like a RoboRepo one.
- A fake scanner that exits non-zero, hangs past the timeout, or prints invalid SARIF leaves the
  install working, and the engine status names the reason.
- With no scanner on `PATH`, an interactive first `package source add` of a GitHub source asks the
  question once; answering "n" records it, and a later install does not ask.
- Answering yes with a fake `uv` on `PATH` runs `uv tool install cisco-ai-skill-scanner==<pin>`
  with the no-download option; with only a fake `pipx`, runs `pipx install` with the same pin;
  with neither, prints the command and records the answer.
- A `--json` run, a `--yes` run, or a run without a terminal never asks and records nothing.
- `package update` never asks.
- The portal add-source dialog for a GitHub location shows the ticked checkbox while the offer is
  open and hides it once answered or once the scanner is on `PATH`.
- `doctor --installed` gives the scanner hint only while a git package is installed and the scanner
  is absent.
- No code path runs `uvx`, `scan-repo`, or an online scanner option.

### Tests

| Check | Covers |
| --- | --- |
| `scripts/test/package-audit-cisco-check.mjs` (new) | Fake `skill-scanner` (a `node` script on a temporary `PATH`, as `scripts/test/telemetry-synthetic-provider-check.mjs` fakes a provider) printing the SARIF fixture: parsing, severity mapping, fingerprints, exact arguments, non-zero exit, timeout, invalid SARIF, absent scanner. Fake `uv` and `pipx`: pinned install command, no-download option, neither present, installed but not on `PATH`. Offer state read and write |
| `scripts/test/package-source-git-check.mjs` | Cisco findings in install and update output in Prompt order; a critical Cisco finding refused without `--allow-critical`; the question asked once in an interactive add or install, never in `--json`, `--yes`, non-terminal, or update runs |
| `scripts/test/package-provenance-check.mjs` | The doctor hint appears only with a git package installed and no scanner |
| `scripts/test/portal-package-routes-check.mjs` | The add-source and install routes record the checkbox answer and run the fake install in the child runner |
| `scripts/test/portal-ui/package-sources.spec.mjs` (`npm run test:portal-ui`) | The checkbox is ticked by default, shows only while the offer is open, and its value reaches the request |

These touch the package install flow, a portal route, and an outside-tool install, so the tests for
those flows run locally and CI runs the full gate (`npm run check`).

## Risks

| Risk | Mitigation |
| --- | --- |
| Installing a third-party tool is itself a supply-chain risk | Pinned to one version; installed only after the user's yes; only through `uv` or `pipx`; never `uvx` |
| A future scanner version changes its SARIF output or flags | The pin fixes the version RoboRepo installs; parsing that fails records the engine as skipped, never as clean |
| A user's own newer or older scanner behaves differently | Same fail-soft parsing; the engine status says it was skipped and why |
| The scanner flags ordinary packages and users learn to click through | Its findings carry the same new and accepted marks as RoboRepo's on update; severities come from the scanner, checked against the fixture |
| `uv` would download a Python | The install forbids Python downloads; the failure prints the command instead |
| The offer feels like nagging | One question per machine, any answer ends it, and non-interactive runs never ask |

## Open questions

None.

## Decision Log

- **2026-12-08: Optional, offered once with "yes" preselected, pinned, through `uv` or `pipx`.**
  Decided by the user. A silent default install was rejected: it adds a Python tool and an outside
  supply-chain dependency without the user knowing. Only showing the command, as an earlier draft of
  the audit plan did, was the simpler option and was also rejected: the user wanted the extra layer
  easy to get.
- **2026-12-08: Out of the audit plan, into this unprioritized plan.** Decided by the user. The
  audit ships with RoboRepo's rules and the LLM review; this plan is an extra layer nothing waits
  for.
- **2026-12-08: Cisco findings follow the same rules as RoboRepo's.** Its static and dataflow
  engines are deterministic and offline, like RoboRepo's rules, so their findings count the same way,
  including a critical refusal. Only the LLM review is capped at `high`, because it judges intent.
- **2026-12-08: The portal asks too, as a checkbox ticked by default.** Decided by the user with
  the one-time offer. A CLI-only offer, with the portal showing just the command, was smaller but
  would leave portal-only users without the offer.
- **2026-12-08: Any answer ends the offer.** A failed install is recorded too, so the question
  never repeats; the engine status and doctor hint keep the suggestion visible.

## Related plans

| Plan | Relationship | What it means here |
| --- | --- | --- |
| Audit Every Third-Party Package Before It Installs or Updates (4qzo8h0s) | Dependency | Defines the audit module, report, Prompt order, and doctor checks this plan plugs into. This plan cannot start until it lands |
| Package Management Part 05: Add a Skill You Already Have With One Command (user-managed-packages-and-add-workflows) | Related | Its add screens call the same install functions, so a third-party install from them reaches the same one-time offer. If those screens add a third-party source outside the existing add-source dialog, they show the same checkbox |

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/package-sources.md` | In the Audit section the audit plan adds: the Cisco engine, its fixed arguments, the offer and its state file, and the code map row for `package-audit-cisco.mjs` |
| `docs/user/reference/roborepo-cli.md` | The one-time question in `package source add` and `package install`, and the scanner hint in `doctor --installed` |
| `docs/user/reference/config-control-panel.md` | The checkbox in the add-source and install dialogs |
