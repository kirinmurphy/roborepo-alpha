---
id: 7bedr7ra
next_action: "Decide whether the commit-time gate (Phase 2) ships with the wording fix or only if skips recur, then run /plan-promote on this plan."
blocked_by: []
depends_on: []
related: ["ejsc769o", "k7p3m2q", "0jped168"]
reviewed_commit:
worktree:
---

# Agents Load Every Required Paired Skill

## Summary

Each plan-suite lifecycle skill (`/plan-write`, `/plan-promote`, `/plan-execute`, `/plan-review`,
`/plan-close`, `/plan-archive`) lists the skills it depends on in a `## Paired Skills` table. A
`requires` row is meant to be loaded whenever its `Load when` condition matches. Agents still skip
them. During `/plan-promote` on plan `k3tgtn8s`, an agent loaded `technical-writing` but skipped
`test-harness` and `code-style`, although both conditions plainly matched. It judged the loads to be
overhead. Only the end-of-turn skills-loaded line exposed the miss.

This plan closes the gap in two phases:

1. **Wording (no code beyond a check).** Every `requires` row on a lifecycle skill loads either
   `Always` or at a named mode or step of the parent skill. No row asks the agent to judge subject
   matter. Each skill's first workflow step names the skills it loads, and a repository check keeps
   that step, the table, and the rule in agreement.
2. **Commit-time gate (deterministic backstop).** A hook refuses the lifecycle-committing
   `roborepo plans` commands until every unconditional required skill of the running lifecycle
   skill has been loaded in the session. Platform code derives the required set from `SKILL.md`;
   each harness provider reads its own transcript and writes its own refusal. A harness whose
   provider has no adapter keeps the platform default: no gate.

Whether Phase 2 ships now or waits for evidence that Phase 1 is not enough is an open decision (see
Open questions).

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Paired Skills table | The `## Paired Skills` section of a `SKILL.md`, with columns Skill, Relationship, Load when, Contributes. Parsed by `pairedSkillRows` in `scripts/cli/skill-package-boundaries.mjs` |
| `requires` row | A row whose skill the parent package requires. It is always installed while the parent is on |
| Anchored condition | A `Load when` that quotes a mode or step heading of the parent skill (`## Create, Revise, or Sync`, `### 5. Fix what has a clear fix`), so the agent checks which step it is in, not what the work is about |
| Lifecycle-committing command | A `roborepo plans` subcommand that writes the plan store: `save`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`, `approve` |
| Provider adapter | Harness-specific code under `scripts/harnesses/<harness>/`, exposed through a capability declared in `scripts/harnesses/contract.mjs` |

### Current behavior

- The Skill Loading rule (`globals/system/rules/shared/05-skill-loading.md`) says: if the condition
  does not match, do nothing; if it matches and the skill is listed, load it. It does not say when to
  load, and it does not say that cost is no reason to skip.
- Most lifecycle `requires` rows carry subject-matter conditions. Each one is a judgment the agent
  can resolve in its own favor:

  | Skill | Row | `Load when` today |
  | --- | --- | --- |
  | `plan-write` | `technical-writing`, `code-style`, `test-harness` | Creating or substantively revising; the plan specifies where code goes; the plan proposes tests |
  | `plan-promote` | `technical-writing` | **Always** |
  | `plan-promote` | `test-harness`, `code-style` | The plan proposes tests; the plan specifies where code goes |
  | `plan-execute` | `implementation-review` | Every Validator pass |
  | `plan-execute` | `test-harness`, `code-style`, `feature-verification` | The work changes tests; the work places code; delivered behavior needs a demonstration |
  | `plan-review` | `implementation-review` | **Always** |
  | `plan-review` | `test-harness`, `code-style`, `technical-writing` | Judging coverage; reviewing placement; a fix rewrites prose |
  | `plan-close` | `implementation-review`, `test-harness` | **Always** |
  | `plan-close` | `technical-writing` | Writing the completion summary |
  | `plan-archive` | `technical-writing` | The reason needs more than one sentence |

- The conditions on `plan-promote`'s two skipped rows always match. Readiness requires a Proposed
  design and a Validation section (`plan-write`'s `references/plan-schema.md`), so every promoted
  plan proposes verification and nearly every one places code.
- `scripts/test/plan-suite-skills-check.mjs` asserts each lifecycle skill has the table header and
  the rule reference. `scripts/cli/skill-package-boundaries.mjs` checks that every row's skill is
  declared by the package and treats a `Load when` starting with `Always` as unconditional. Nothing
  checks the form of a condition.
- `globals/packages/skill-visibility/` observes reference reads after the fact
  (`PostToolUse` → `[skill-visibility] observed reference read`). It reports; it never blocks.
- `roborepo plans session-title --harness <id>` is the existing pattern for a plan-suite hook: the
  CLI command in `scripts/cli/plans-session-title.mjs` holds the platform logic, checks the
  provider's `session-title` capability, and calls `provider.adapters.sessionTitle` for the
  harness-specific input and output. Codex declares no such capability, so it gets no title.
- `globals/system/hooks/claude/protected-branch-push.mjs` is prior art for a `PreToolUse` hook that
  denies a Bash command.

### Why wording alone may not be enough

The `k3tgtn8s` agent did not misread a condition: it saw that both matched and chose to skip. Phase 1
removes every condition an agent could argue with and adds an explicit "cost is no reason" line, but
compliance is still the model's choice. Phase 2 is the only option that makes a skip impossible to
complete unnoticed.

## Goals

- Every `requires` row on a lifecycle skill loads `Always` or at an anchored mode or step; none
  depends on judging what the work is about.
- Each lifecycle skill's first workflow step names its `Always` loads, before any context builds up.
- `npm run check` fails when a lifecycle `requires` row has an unanchored condition, or when the
  first step's list and the table disagree.
- (Phase 2) In a Claude session, a lifecycle-committing `roborepo plans` command is refused while a
  running lifecycle skill's unconditional required skills are not loaded, and the refusal names them.
- (Phase 2) Harness-specific logic lives only in provider adapters; a provider without the capability
  runs no gate.

## Non-goals

- Changing conditional rows of non-plan-suite skills (`javascript-typescript`, `react`). They are a
  candidate follow-up once this pattern proves out.
- Gating anchored rows. The gate cannot see which mode or step the agent is in, so it enforces
  `Always` rows only; anchored rows rely on Phase 1.
- Proving a loaded skill was applied. Loading is necessary, not sufficient; the Validator passes in
  `/plan-execute` and `/plan-review` judge application.
- Injecting required skills' text automatically (see Alternatives considered).
- A Codex gate adapter in this plan if the Phase 2 spike shows Codex cannot deny a shell command from
  `PreToolUse` (see Open questions).

## Proposed design

### Phase 1: anchored conditions and a first-step load list

#### Target conditions

| Skill | Row | Target `Load when` | Why it is safe |
| --- | --- | --- | --- |
| `plan-write` | `technical-writing`, `code-style`, `test-harness` | Create or Revise, under `## Create, Revise, or Sync`; not Sync | Every created plan needs a Proposed design and a Validation section; Sync is the only mode that writes no design or verification prose |
| `plan-promote` | `technical-writing`, `test-harness`, `code-style` | `Always` | Promotion checks a plan's design and Validation section every time |
| `plan-execute` | `implementation-review`, `test-harness`, `code-style` | `Always` | The Validation Loop always runs checks and reviews placed code |
| `plan-execute` | `feature-verification` | Anchored to the Behavioral evidence handoff step | That step already decides whether a demonstration is needed |
| `plan-review` | `implementation-review`, `test-harness`, `code-style` | `Always` | Step 3 (Check the work) always runs checks and reviews placement |
| `plan-review` | `technical-writing` | Anchored to Step 5 (Fix what has a clear fix), when a fix edits requirements, design, or explanatory prose | Routine review records do not use it; only that step can |
| `plan-close` | `implementation-review`, `test-harness`, `technical-writing` | `Always` | Every close writes the completion summary and `## Verification` |
| `plan-archive` | `technical-writing` | `Always` | Every archive writes a reason; the cost is one small skill on a rare command |

`/plan-promote` verifies the exact step names against each `SKILL.md` before editing.

**Context cost.** `test-harness` and `code-style` together are about 12.7 KB of `SKILL.md` text
(roughly 3,000 tokens) that `/plan-promote` now loads on every run. The `Always` rows on the other
commands add at most the same order of cost. This is small next to one review cycle lost to a skipped
skill. The figure is a byte count divided by four, not a measured token count.

#### Where loads happen

- **First step.** Each lifecycle skill's workflow gains a step 1 (`/plan-write` puts it in Create and
  Revise): "Load `technical-writing`, `test-harness`, and `code-style` now, before reading the plan."
  The list is exactly the table's `Always` rows, or for `/plan-write`, its `Create or Revise` rows.
- **At the anchor.** An anchored row's step names the skill where it applies ("Load
  `feature-verification` before choosing evidence").
- **Rule.** `05-skill-loading.md` gains two sentences: an `Always` row loads before the parent's first
  step, and context or effort cost is never a reason to skip a matching `requires` row.
- **Table lead-in.** Each lifecycle table's opening sentence is replaced with one shared line, "Load
  these as the Load when column says." Today the lead-ins differ, and every one but `plan-promote`'s invites judgment:
  `plan-close` and `plan-archive` say "Load these when the run calls for them", `plan-promote` says
  "Load these as part of the review", `plan-execute` says "Load these by subject matter while
  implementing", and `plan-write` and `plan-review` say "Load a paired skill only when its rules
  materially constrain the current work".

#### Repository check

`scripts/test/plan-suite-skills-check.mjs` adds, for each lifecycle skill:

- every `requires` row's `Load when` starts with `Always`, or quotes a mode or step heading that exists
  in the same `SKILL.md` (for `/plan-write`, `## Create, Revise, or Sync`);
- the first workflow step names exactly the `Always` rows (for `/plan-write`, the `Create or Revise`
  rows);
- an anchored row's skill name appears in the anchored section's text.

Rows are read with the existing `pairedSkillRows`; the check adds no new parser.

### Phase 2: commit-time gate

```mermaid
sequenceDiagram
  participant Agent
  participant Harness
  participant Gate as roborepo plans skill-gate
  participant Adapter as Provider adapter
  participant Skills as SKILL.md tables
  Agent->>Harness: Bash "roborepo plans promote <plan>"
  Harness->>Gate: PreToolUse hook input on stdin
  Gate->>Gate: exit 0 unless the command is a lifecycle-committing plans command
  Gate->>Adapter: readHookInput, then loadedSkills from the transcript
  Adapter-->>Gate: command, loaded skill names
  Gate->>Skills: read Always requires rows of each loaded lifecycle skill
  Gate-->>Harness: allow, or deny output built by the adapter naming missing skills
  Harness-->>Agent: command runs, or refusal reason
```

| Piece | Owner | Responsibility |
| --- | --- | --- |
| `scripts/cli/plans-skill-gate.mjs` (`roborepo plans skill-gate --harness <id>`) | Platform | Cheap command filter; capability check; required set; decision; fail open |
| A platform module under `modules/plan-suite/` | Platform | Lifecycle skill list, gated subcommands, required-set derivation from the tables |
| `paired-skill-gate` capability in `scripts/harnesses/contract.mjs` | Platform | Declares adapter methods `readHookInput`, `loadedSkills`, `denyOutput` |
| `scripts/harnesses/claude/` adapter | Claude provider | Reads the `PreToolUse` payload and transcript: `Skill` tool calls and `<command-name>/plan-…</command-name>` prompts count as loads; writes the `permissionDecision: deny` output |
| `scripts/harnesses/codex/` adapter | Codex provider | Reads of `<skills root>/<skill>/SKILL.md` count as loads (the same shell-read detection as the Codex skill-reference observer); deny output per Codex `PreToolUse`, if the spike confirms it |
| `globals/packages/plan-suite/hooks-claude.json`, and a new `hooks-codex.json` if the Codex adapter ships | Package | Registers the `PreToolUse` hook on Bash |

Behavior:

- **Platform default.** A provider without the capability gets no gate. The command exits 0 silently,
  and the Phase 1 wording is the only control.
- **Which skills count as running.** Any lifecycle skill loaded in the session. The required set is the
  union of their `Always` `requires` rows. A session that loaded no lifecycle skill (a person running
  `roborepo plans save` by hand) is never gated.
- **Refusal text.** Names the lifecycle skill and each missing skill, and says to load them and recheck
  the work this command records against them before rerunning. Retrying without rechecking satisfies
  the gate but not the intent; the text says so.
- **Fail open.** A malformed payload, an unreadable transcript, or a parse error exits 0 with no output.
  A broken gate must never block the plan store.
- **Cost.** The hook runs on every Bash call. The command filter runs before any file read, so a
  non-plans command pays only the process start of `roborepo`. The spike measures that start time.

`pairedSkillRows` lives in `scripts/cli/`. If a `modules/` file importing it breaks the repository's
layering, move the parser to a shared location first; decide this at promotion with `code-style`.

## Alternatives considered

| Option | Verdict | Reason |
| --- | --- | --- |
| 1. `Always` conditions for lifecycle rows | **Adopted**, with anchored conditions where `Always` would load a skill a mode never uses | Removes the judgment call at negligible cost |
| 2. Numbered first step that lists the loads | **Adopted** | Front-loads the loads in the form agents follow most reliably; the check prevents drift from the table |
| 3. Name the skill at the step where it is used | **Adopted for anchored rows only** | For `Always` rows the first step already names them; repeating it at every use adds text without changing behavior |
| 4. Completion report gives a reason per skipped required skill | Rejected | The rule already requires naming skips, and once rows are `Always` or anchored there is no legitimate skip to explain. A required reason is still self-report after the fact |
| 5. Front-load loads before context builds | **Subsumed by 2** | The first step is the front-load |
| 6. `PreToolUse` gate on lifecycle-committing commands | **Adopted as Phase 2**, pending the Open question | The only option that stops a deliberate skip. Enforces `Always` rows only, and fires at commit time, after most work is done |
| 7. Machine-checkable conditions tied to plan sections, plus a validator | **Adopted in reduced form** | The check enforces condition *form* (Always or anchored), not plan-section conditions. Tying loads to `## Validation` adds a second vocabulary when step anchors already make conditions decidable |
| Hook injects required skills' text when the parent loads | Rejected | Deterministic and early, but duplicates context if the agent also loads the skill, bypasses the skills-loaded report, and may exceed hook output limits (unverified) |
| Hook reminds the agent of required skills when the parent loads | Rejected | Same reliability as the first-step list, at the cost of a hook on every skill load |

## Implementation checklist

### Phase 1

- [ ] Rewrite each lifecycle `requires` row's `Load when` per the Target conditions table, after
      confirming each anchor's heading name in its `SKILL.md`.
- [ ] Add the first-step load list to each lifecycle skill (`/plan-write`: Create and Revise).
- [ ] Name each anchored row's skill in its anchored step.
- [ ] Replace each lifecycle table's lead-in sentence with the shared line that points at the Load
      when column.
- [ ] Add the two sentences to `globals/system/rules/shared/05-skill-loading.md` and regenerate the
      harness rules.
- [ ] Extend `scripts/test/plan-suite-skills-check.mjs` with the three checks, each with a failing
      fixture shown to fail before the skill edits land.

### Phase 2 (if the Open question keeps it in this plan)

- [ ] Spike: confirm Claude transcripts still list `Skill` calls and slash-command prompts after
      context compaction; confirm whether Codex `PreToolUse` can deny a shell command and how; measure
      `roborepo` process start for a non-plans Bash call.
- [ ] Add the `paired-skill-gate` capability to `scripts/harnesses/contract.mjs`.
- [ ] Add the platform module and `roborepo plans skill-gate --harness <id>`.
- [ ] Add the Claude adapter; add the Codex adapter if the spike confirms a deny path.
- [ ] Register the hook in `globals/packages/plan-suite/hooks-claude.json`, and in a new
      `hooks-codex.json` plus its `package.config.json` resource entry if the Codex adapter ships.
- [ ] Add `scripts/test/plans-skill-gate-check.mjs`.

## Validation

| Check | Proves |
| --- | --- |
| `node scripts/test/plan-suite-skills-check.mjs` | Every lifecycle `requires` row is `Always` or anchored; first-step lists match the tables; anchored skills are named at their anchors |
| `node scripts/test/skill-package-boundaries-check.mjs` | New `Always` rows do not create an unconditional hand-off between packages that neither requires |
| `node scripts/test/plans-skill-gate-check.mjs` (Phase 2) | With fixture hook payloads and transcripts: missing required skill → deny naming it; all loaded → allow; non-gated command → allow without reading the transcript; no lifecycle skill loaded → allow; provider without the capability → allow; malformed input → silent allow |
| `npm run check` | Repository health after rule regeneration and hook registration (the tier for harness config and generated outputs) |
| Live run, in the opt-in eval suite planned by `0jped168` or by hand | An agent running `/plan-promote` on a fixture plan loads all three required skills; with Phase 2, a session that skips one has `roborepo plans promote` refused |

## Risks

- **Rubber-stamp retry.** After a Phase 2 refusal an agent can load the skills and rerun without
  rechecking its work. The refusal text asks for a recheck; the `/plan-review` Validator is the
  backstop.
- **Hook latency.** A `PreToolUse` Bash hook adds a process start to every Bash call. If the spike shows
  it is noticeable, the hook needs a cheaper filter before invoking `roborepo`.
- **Over-loading.** `Always` loads a skill on the rare run that does not need it, for example a
  documentation-only plan loading `code-style`. Accepted: a small fixed cost against an unbounded
  review cost.

## Open questions

1. **Ship Phase 2 now, or only if skips recur?**
   - *Now:* the only control that stops a deliberate skip, which is what happened on `k3tgtn8s`.
     Costs a new capability, two adapters, a hook on every Bash call, and a spike.
   - *Later:* Phase 1 alone is a small prose change plus one check. If a skills-loaded line shows a
     skipped `Always` row again, Phase 2 becomes its own plan.
   - **Recommendation:** ship Phase 1 first and keep Phase 2 in this plan as a second pull request,
     started only if a skip recurs or the owner wants it regardless. The `k3tgtn8s` skip was deliberate,
     so wording may not be enough, but Phase 1 is cheap enough to test that first.
2. **Codex gate.** If Codex `PreToolUse` cannot deny a shell command, Codex keeps the platform default
   (no gate) and the plan records it as a known gap rather than adding a Codex-specific workaround.
   Recommendation: accept the gap.

## Documentation impact

- `globals/system/rules/shared/05-skill-loading.md` and the rule outputs generated from it: the two new
  sentences.
- Each lifecycle `SKILL.md`: conditions, first step, and anchors.
- `docs/user/guides/plan/lifecycle/plan-suite.md`: how lifecycle commands load their paired skills.
- Phase 2: `docs/user/reference/claude-hooks.md` and `docs/user/reference/roborepo-cli.md` list
  `plans skill-gate` beside `plans session-title`; `docs/internal/harness-provider-interface.md`
  documents the `paired-skill-gate` capability; `docs/user/guides/harnesses/supported-harnesses.md`
  says which harnesses have the gate.
