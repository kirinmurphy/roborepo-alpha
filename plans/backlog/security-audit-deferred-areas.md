---
id: x29i67oz
next_action: Decide whether this audit runs source-only now or waits for the planned sandboxed launcher (see Open questions), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: ["8bjltk2n"]
reviewed_commit: 7f97d8eb8082a212497a230cde8b3fe1b47ba38a
worktree:
---

# Audit the three areas the first security audit skipped

## Summary

The first full security audit of RoboRepo (run 1, December 2026) ran out of budget before it could
review three areas its own gap-checking agents flagged as risky. This plan runs a second audit pass
(run 2) with the same security-audit skill, scoped to only those three areas, so the audit record no
longer has a known hole. Each area sits where an agent's input reaches a process or a verdict the
developer trusts:

| # | Area | What could go wrong |
| --- | --- | --- |
| 1 | Restoring an archived worktree to a chosen folder | An agent picks the destination and the archive ref for a command that runs outside the agent sandbox and needs no approval, so a bad path could write where the agent itself cannot |
| 2 | The Codex sandbox's write grant for the plans store | The grant deliberately avoids Git config files, yet allows writes to a folder that holds files telling Git where its config lives |
| 3 | The branch-protection check for the agent's bot account | If the check reads GitHub's rules too generously, RoboRepo tells the developer the bot cannot merge unreviewed work when it can |

The run produces findings, not code. Anything it confirms or leaves as a lead goes to a fix plan.

## Context

### Terms the audit skill uses

| Term | Meaning |
| --- | --- |
| Unit | One audited slice: a surface, the trust boundary it crosses, and an attack class |
| Coverage ledger | `coverage-ledger.json`, every unit and its status (`planned`, `covered`, `deferred`, `out_of_scope`, and so on) |
| Reconnaissance | Agents that map the code before hunting |
| Hunter | An agent assigned one unit to look for vulnerabilities |
| Coverage critic | An agent that reviews a wave of hunting for gaps and may add units; a final-clean critic does one last gap check |
| Candidate | A possible finding a hunter reports |
| Verifier | A fresh agent that checks a candidate independently; it ends *confirmed*, *rejected*, or *needs validation* (the deciding fact cannot be settled from source) |
| Fingerprint | A stable id for one finding's root cause, used to link records across runs |

### Run 1

Run 1 audited the whole repository at commit `1cbfdd3f` with the `standard` profile and a budget of
30 agent invocations, and spent 29. It ran **source-only**: the skill executes target code only
inside an OS-enforced sandbox, and none could be created from inside the agent's own sandbox. It
ended with 0 confirmed findings and 16 leads marked *needs validation*.

Its coverage ledger records the three areas
below as `deferred` with reason `budget_cannot_reserve_critics_and_validation`: critics accepted
them, but the budget left had to be kept for the final critic and for verifying existing records.
The run-1 files sit in the security-audit skill's default output folder for this repo, under
`run-1/` (`coverage-ledger.json`, `findings.json`, `REPORT.md`, `architecture.md`,
`run-metadata.json`).

A separate session is testing the 16 run-1 leads by hand and will write a fix plan for those that
hold. This plan does not touch them.

### The three deferred units

Each unit below is copied from run 1's ledger: its entry paths, and why the critic accepted it.
Paths are repo-relative.

**1. Worktree restore destination.** `roborepo git worktrees restore <ref> --destination <path>`
takes both values from the caller (`scripts/cli/worktree-cleanup.mjs`). A ref under
`refs/roborepo/abandoned/` goes to the legacy-backup restore
(`modules/repositories/worktree-legacy-recovery.mjs` around line 101); any other goes to the
snapshot restore (`modules/repositories/worktree-snapshot.mjs` around line 89), which alone checks
the ref against a fixed `refs/roborepo/worktree-archives/<uuid>` pattern. Both paths pass the
destination to `git worktree add` after `path.resolve`, an "already exists" check, and a
symlink-ancestor walk. The separate `legacy-recovery` command takes no destination, but reviews and
discards the same legacy refs. The question is whether an
agent-chosen destination or ref lets an auto-allowed, unsandboxed process write somewhere the agent
sandbox forbids.

- Entry paths: `scripts/cli/worktree-cleanup.mjs`, `modules/repositories/worktree-snapshot.mjs`,
  `modules/repositories/worktree-legacy-recovery.mjs`,
  `modules/repositories/worktree-preservation.mjs`,
  `manifests/platform/cli/command-definitions/git/worktrees-restore.command.json`,
  `manifests/platform/cli/command-definitions/git/worktrees-legacy-recovery.command.json`,
  `scripts/harnesses/claude/sandbox-settings.mjs`, `manifests/inventory/agent-permissions.json`.
- Attack class: resource and file handling, with the local-IPC "privileged helper as confused
  deputy" and "file ownership and TOCTOU" blocks and the AI "excessive agency" block.

**2. Codex write grant for the plans store's admin folder.**
`scripts/harnesses/codex/plans-store-grants.mjs` lets Codex's sandbox write the paths a plans-store
commit needs. Its comment says the whole Git directory is not granted because writing `hooks/` or
`config` would run code outside the sandbox. It does grant `<adminDir>/**`, the plans worktree's
own folder under `.git/worktrees/` (`modules/plan-suite/plan-store.mjs` line 84). That folder holds
`commondir`, which tells Git where the shared Git directory (and its `config` and `hooks/`) is, and
`config.worktree`, a per-worktree config file. The question is whether a sandboxed Codex write there
makes a later `git` run outside the sandbox, such as the portal's plan routes or a command in the
developer's own terminal, load attacker-chosen config or hooks.

- Entry paths: `scripts/harnesses/codex/plans-store-grants.mjs`, `scripts/harnesses/codex/index.mjs`,
  `modules/plan-suite/plan-store.mjs`, `scripts/harnesses/permission-workspace-roots.mjs`,
  `modules/plan-suite/plan-git.mjs`, `scripts/cli/portal-routes-plans.mjs`.
- Attack class: chained vulnerabilities and trust boundaries, with the supply-chain "untrusted code
  in a privileged workflow" block and the AI "excessive agency" block.

**3. Branch-protection verdict for the bot account.** `roborepo protect`, the portal's repo
protection route, and `checkProtection` in `modules/forge/agent-identity.mjs` (around line 216)
decide whether GitHub stops the bot from merging unreviewed work. They rely on `rulesetDrift`,
`ruleAtLeastAsStrict`, `sameTarget`, and `bypassNoWider` in
`modules/forge/providers/github/protection-policy.mjs` (lines 96–183). The question is whether
organization rulesets, bypass lists the user cannot see, ref-pattern matching, or rules counted as
applying when RoboRepo does not manage them can produce a "protected" verdict that is false.

- Entry paths: `modules/forge/providers/github/protection.mjs`,
  `modules/forge/providers/github/protection-policy.mjs`, `modules/forge/protection.mjs`,
  `modules/forge/agent-identity.mjs`, `scripts/cli/protect.mjs`,
  `scripts/cli/repository-protection.mjs`, `scripts/cli/portal-routes-repositories.mjs`.
- Attack class: business logic, with the supply-chain "CI and automation" block and the AI "tool and
  action" block.

### Source changed since run 1

Between run 1's commit and `7f97d8eb`, files in or near these units changed, among them
`scripts/cli/worktree-cleanup.mjs` (worktree cleanup now skips the session running it),
`modules/repositories/worktree-artifacts.mjs`, `manifests/inventory/agent-permissions.json`,
`scripts/harnesses/contract.mjs`, `modules/forge/contract.mjs`, and
`modules/forge/providers/github/pull-requests.mjs`. Run 1 never
reviewed these units, so nothing from it is carried forward as evidence; the change only means the
run must pin its own source commit.

## Goals

- Each of the three units ends run 2 with a final status other than `deferred`, backed by a hunter
  review, critic passes, and independent verification of every candidate.
- Run 2's records are linked to run 1's as a prior run, so the two runs together cover the whole
  repository.
- Every new confirmed finding or needs-validation lead has a home in a fix plan.

## Non-goals

- Re-auditing anything else, including the 16 run-1 leads; the hand-testing session owns those.
- Fixing anything the run finds. Fixes go through their own plan and pull request.
- Building the sandboxed launcher. That is separate work (see Open questions).

## Proposed design

### Run shape

| Setting | Value | Why |
| --- | --- | --- |
| Skill and mode | `security-audit`, full audit mode, scoped run | The skill's scoped mode seeds ledger units only for named surfaces and labels everything else `out_of_scope`, never `covered` |
| Profile | `standard` | Same as run 1, so critic and verifier rules match and the two ledgers compare directly |
| Scope | The three units above, with their run-1 starting paths and companion blocks | Recon and hunters start where run 1's critics pointed |
| Prior run | Run 1's folder, passed explicitly | Run 1 sits in the skill's default folder and run 2 in a scratch folder (next row), so naming run 1 removes any guesswork; `run-metadata.json` records it under prior runs |
| Output folder | `run-2/` inside the folder `roborepo scratch security-audit-roborepo` prints | RoboRepo's temporary-files rule sends skill output that defaults to the home folder into a scratch folder instead |
| Source ref | The `main` commit at launch, clean checkout | Recorded in `run-metadata.json` |
| Execution | Source-only, unless the open question below is answered the other way | See Open questions |

Any later `roborepo scratch` call may remove a scratch folder: once it has gone 14 days unchanged,
or sooner, oldest first, while the scratch store is over 500 MB. Run 1's folder is not under scratch and
stays. So before closing, this plan records run 2's results in its own Verification section and
moves every lead into a fix plan; the scratch copy is a working copy only.

Every other part of the repository, and each run-1 unit, is recorded `out_of_scope` in run 2's
ledger, with the run-1 leads noted as being validated by hand elsewhere.

### Budget: 17 agent invocations

The skill counts every agent call against one budget and reserves critics and verifiers before any
hunter starts. Sized for three units:

| Phase | Calls | Basis |
| --- | --- | --- |
| Reconnaissance | 4 | The skill's fixed baseline; each is narrowed to the three units and reads run 1's `architecture.md` as input |
| Hunters, wave 1 | 3 | One per unit |
| Post-wave critic | 1 | Required after each `standard` wave |
| Final-clean critic | 1 | Required, distinct from the post-wave critic |
| Wave-2 contingency | 2 | One more hunter and its post-wave critic, if the first critic accepts a new unit adjacent to these three |
| Verifiers | 6 | `standard` uses up to two per surviving candidate (candidate validation, then final record verification); reserved for three candidates |
| **Total** | **17** | Minimum the skill's gate accepts is 7 (4 recon + 2 critics + 1 verifier) |

If more than three candidates survive, the skill stops hunting and validates in fingerprint order;
the run is then reported incomplete, never silently cut. Do not raise the budget mid-run without the
user.

### How the run is started

From a clean `main` checkout, run `/security-audit` with this request (fill in the two folders):

```text
Full audit, scoped run, profile standard, budget 17 agent invocations, source-only.
Scope: the three units recorded as "deferred" in the prior run's coverage-ledger.json:
worktree restore/legacy-recovery --destination, Codex plans-store adminDir write grant, and the
branch-protection verdict for the agent bot identity. Use each unit's starting_paths and
selected_companion_blocks from that ledger. Record everything else out_of_scope.
Prior run: <run-1 folder>. Output folder: <scratch folder>/run-2.
```

### What happens to results

```mermaid
flowchart LR
  R[Run 2 records] -->|each gets| C{Final status}
  C -->|confirmed: added to| F[Fix plan]
  C -->|needs validation: added to| F
  C -->|rejected or no finding: summarized in| V[This plan's Verification section]
  V -->|links to| F
```

The fix plan is the one the hand-testing session writes for run 1's leads, if it exists by then;
otherwise a new plan made with `/plan-write`. A needs-validation lead enters it with its deciding
fact and validation steps, so whoever validates run 1's leads can validate it the same way.

## Implementation plan

- [ ] Settle the execution decision in Open questions and record it in the Decision Log.
- [ ] Confirm the run-1 folder still holds `coverage-ledger.json` and `findings.json`, and that the
      three units are still `deferred` there.
- [ ] Print the scratch folder with `roborepo scratch security-audit-roborepo` and confirm `run-2/`
      does not exist yet.
- [ ] Start the run with the request above from a clean `main` checkout.
- [ ] Check `run-metadata.json`: scoped run, `standard`, budget 17, run 1 listed under prior runs,
      `run_status` `complete` (or `incomplete` with its reason reported).
- [ ] Check the ledger: each of the three units has a final status other than `deferred`; every other
      unit is `out_of_scope`.
- [ ] Add each confirmed finding and needs-validation lead to the fix plan.
- [ ] Record run 2's result summary in this plan's Verification section.

## Validation

The run itself is the work, so validation reads its outputs rather than running tests.

- `run-metadata.json` names a scoped `standard` run, budget 17 or less spent, the source commit, and
  run 1 as a prior run.
- `coverage-ledger.json` lists the three units with a final status, and no unit marked `covered`
  outside them.
- `REPORT.md` states in its first section that this is partial coverage and that run 1 covers the
  rest.
- `findings.json` passes the skill's schema check, which the skill runs before its report.
- Every confirmed or needs-validation record appears in the fix plan, by fingerprint.

## Risks

- **Source-only may settle little.** Areas 1 and 2 turn on how `git` behaves with a crafted path or
  admin folder, which source can describe but only execution confirms. Expect needs-validation leads
  rather than confirmed findings for those two.
- **Area 3 depends on GitHub's responses.** The policy functions are pure and could be checked with
  fixture inputs, but the skill counts running them as executing target code. Real organization
  rulesets cannot be probed at all under the skill's rules.
- **Scratch expiry.** A later `roborepo scratch` call can remove the run folder once it has
  gone 14 days unchanged, or earlier while the scratch store is over 500 MB. The Verification step above
  is what keeps the results.

## Open questions

**Run source-only now, or wait for a sandboxed launcher?** A separate design session recommends a
single `roborepo sandbox run` launcher (a fresh VM per run using Apple's `container` tool on macOS,
hardened Docker otherwise) that the security-audit skill could call, which would let the run execute
the small local checks that confirm a lead. No plan for it exists yet; the closest is the backlog
plan *Keep local agent work within useful boundaries: Codex — Part 3: Isolated browser testing*
(8bjltk2n), which itself waits on two other plans.

| Option | Leads to | Cost |
| --- | --- | --- |
| **Source-only now** (recommended) | The hole in run 1's coverage closes now. Areas 1 and 2 likely end as needs-validation leads with exact local test steps; they join run 1's 16 leads, which are already being tested by hand | 17 agent calls now; validation effort later, by the same route run 1's leads take |
| Sandbox first | Leads can be confirmed or rejected inside the run | The audit waits an unbounded time for a launcher with no plan yet; this plan would gain a `depends_on` on it |

Recommendation: source-only now. The hand-testing route already exists for run 1's leads, so new
leads have a validation path today, and the launcher, when it lands, can re-check them in a later
run.

## Documentation impact

No reader-facing doc changes. The run's outputs live outside the repository, and its durable results
go into this plan and the fix plan.

## Alternatives considered

Reviewing the three areas by hand in one session would cost about one agent call, but drops the
coverage ledger, the critic passes, and independent verification, so run 1's ledger would keep
showing the three units as deferred. This plan keeps the skill's run so the two ledgers together
record full coverage.

## Decision Log

- 2026-12-04: Universal `security` namespace; no project namespace covers an audit spanning git,
  harness, and plan-store code.
