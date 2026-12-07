---
id: kw3zm7a0
next_action: "Run /plan-execute. Start with the spike: confirm a Claude transcript still lists earlier Skill calls and slash-command prompts after context compaction, and that a Codex PreToolUse payload leads to a transcript that shows earlier SKILL.md reads."
blocked_by: []
depends_on: ["7bedr7ra"]
related: ["0jped168"]
reviewed_commit: 4b2b5250
worktree: skills-required-paired-load-gate
---

# Commit-Time Gate for Required Paired Skills

## Summary

[[7bedr7ra]] (landed in #131) made every `requires` row on a plan-suite lifecycle skill load
`Always` or at a named step, and opened each skill with a `Load first:` line. That is wording: an
agent can still decide to skip a load, as one did during `/plan-promote` on `k3tgtn8s`. This plan
adds a deterministic backstop. A `PreToolUse` hook refuses the lifecycle-committing
`roborepo plans` commands until every `Always` required skill of the running lifecycle skills has
been loaded in the session. Platform code derives the required set from `SKILL.md`; each harness
provider reads its own transcript and writes its own refusal. A harness whose provider has no
adapter keeps the platform default: no gate.

This plan was split from [[7bedr7ra]] on 2026-12-06 so that plan could close on its own. The owner
asked to promote it on 2026-12-07, without waiting for a skip to recur.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Lifecycle skill | A plan-suite skill under `globals/packages/plan-suite/skills/` |
| Anchored row | A `requires` row whose Load when names a mode or step (for example "At step 5") rather than `Always` |
| Lifecycle-committing command | A `roborepo plans` subcommand that writes the plan store: `save`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`, `approve` |
| Provider adapter | Harness-specific code under `scripts/harnesses/<harness>/`, exposed through a capability declared in `scripts/harnesses/contract.mjs` and listed in `globals/harnesses/<harness>/provider.json` |

### Current behavior

- `roborepo plans session-title --harness <id>` is the existing pattern for a plan-suite hook. The
  CLI command in `scripts/cli/plans-session-title.mjs` holds the platform logic, checks the
  provider's `session-title` capability, and calls `provider.adapters.sessionTitle` for the
  harness-specific input and output. The command is wired through
  `manifests/platform/cli/command-definitions/internal/plans-session-title.command.json` and the
  subcommand switch in `scripts/cli/plans-command.mjs`. Codex declares no such capability, so it
  gets no title.
- A capability is a name in `HARNESS_CAPABILITIES` and `CAPABILITY_REQUIRED_METHODS`
  (`scripts/harnesses/contract.mjs`), an enum value in
  `scripts/harnesses/provider-manifest.schema.json`, and an entry in each declaring provider's
  `provider.json`. `scripts/test/harness-manifest-check.mjs` asserts which providers declare
  `session-title`.
- `PreToolUse` denial of a shell command already works in both harnesses:
  `globals/system/hooks/claude/protected-branch-push.mjs` for Claude and
  `globals/harnesses/codex/hooks/protected-branch-push.mjs` for Codex, which returns
  `hookSpecificOutput.permissionDecision`.
- `globals/packages/skill-visibility/` observes skill reference reads after the fact and never
  blocks. Its Codex observer recognizes only `sed -n <range> <path>` reads of `references/` files.
- `scripts/cli/skill-package-boundaries.mjs` exports `pairedSkillRows` and `isAlwaysCondition`.
  `modules/plan-suite/index.mjs` already imports from `scripts/cli/` (`markdown-render.mjs`), so a
  `modules/plan-suite/` file may import them without breaking an existing layering rule.
- `scripts/harnesses/transcript-locate.mjs` exports `locateTranscript(sessionId, harness)`.
- Lifecycle skills with `Always` requires rows today: `plan-promote`, `plan-execute`,
  `plan-review`, `plan-close`, `plan-archive`. `plan-write` anchors all its rows to a mode, and
  `plan-suite-init` has none, so neither adds to the required set.
- Hook cost, measured on 2026-12-07 on macOS: `roborepo plans session-title --harness claude` with
  empty input takes 0.24 s, against 0.09 s for a bare `node -e ''`. The `roborepo` launcher is a
  Bash script that starts Node twice.

## Goals

- In a Claude or Codex session, a lifecycle-committing `roborepo plans` command is refused while a
  loaded lifecycle skill's `Always` required skills are not loaded, and the refusal names them.
- Harness-specific logic lives only in provider adapters; a provider without the capability runs no
  gate.
- A Bash call that is not a `roborepo plans` command pays no more than one bare Node start.

## Non-goals

- Gating anchored rows. The gate cannot see which mode or step the agent is in, so it enforces
  `Always` rows only.
- Checking that the agent applied a loaded skill. The gate sees loads, not use.

## Proposed design

```mermaid
sequenceDiagram
  participant Agent
  participant Harness
  participant Filter as Prefilter hook script
  participant Gate as roborepo plans skill-gate
  participant Adapter as Provider adapter
  participant Skills as SKILL.md tables
  Agent->>Harness: runs Bash "roborepo plans promote <plan>"
  Harness->>Filter: sends PreToolUse hook input on stdin
  Filter->>Filter: exits 0 unless the input names "roborepo plans"
  Filter->>Gate: passes the input on stdin
  Gate->>Gate: exits 0 unless the command is lifecycle-committing
  Gate->>Adapter: asks for the command and loaded skills
  Adapter-->>Gate: returns command and loaded skill names
  Gate->>Skills: reads Always requires rows of each loaded lifecycle skill
  Gate-->>Harness: allows, or returns the adapter's deny output naming missing skills
  Harness-->>Agent: runs the command, or shows the refusal reason
```

| Piece | Owner | Responsibility |
| --- | --- | --- |
| Prefilter hook script in `globals/packages/plan-suite/hooks/` | Package | Reads stdin; exits 0 unless the raw text contains `roborepo plans`; otherwise runs `roborepo plans skill-gate --harness <id>` with the same input and relays its output. Imports nothing from the repo |
| `scripts/cli/plans-skill-gate.mjs` (`roborepo plans skill-gate --harness <id>`) | Platform | Exact command parse; capability check; required set; decision; fail open |
| A platform module under `modules/plan-suite/` | Platform | Lifecycle skill list, gated subcommands, required-set derivation with `pairedSkillRows` and `isAlwaysCondition` |
| `paired-skill-gate` capability | Platform | Declares adapter group `pairedSkillGate` with methods `readHookInput`, `loadedSkills`, `denyOutput` |
| `scripts/harnesses/claude/` adapter | Claude provider | Reads the `PreToolUse` payload and its `transcript_path`: `Skill` tool calls and `<command-name>/plan-…</command-name>` prompts count as loads; writes the `permissionDecision: deny` output |
| `scripts/harnesses/codex/` adapter | Codex provider | Finds the transcript from the payload (falling back to `locateTranscript`); any earlier shell command whose text names `<skills root>/<skill>/SKILL.md` counts as a load of `<skill>`; writes the deny output in the shape `protected-branch-push.mjs` uses |
| `globals/packages/plan-suite/hooks-claude.json` and a new `hooks-codex.json` | Package | Register the prefilter on `PreToolUse` for shell commands |

Behavior:

- **Platform default.** A provider without the capability gets no gate. The command exits 0 silently.
- **Which skills count as running.** Any lifecycle skill loaded in the session. The required set is the
  union of their `Always` `requires` rows. A session that loaded no lifecycle skill (a person running
  `roborepo plans save` by hand) is never gated.
- **Refusal text.** Names the lifecycle skill and each missing skill, and says to load them and recheck
  the work this command records against them before rerunning.
- **Fail open.** A malformed payload, an unreadable transcript, or a parse error exits 0 with no output.
  A broken gate must never block the plan store.
- **Cost.** The prefilter is the only process a non-plans Bash call starts. The full `roborepo` launch
  (0.24 s) happens only for commands that name `roborepo plans`.
- **Codex detection is deliberately broad.** Matching any shell command that names a `SKILL.md`
  path, rather than the observer's `sed -n` form, avoids refusing an agent that read the skill
  another way. A false allow is cheaper than a false deny for a backstop.

## Implementation checklist

- [ ] Spike: confirm a Claude transcript still lists earlier `Skill` calls and slash-command prompts
      after context compaction; confirm what a Codex `PreToolUse` payload carries to find the
      session transcript, and that an earlier `SKILL.md` read appears in it. Record the results in the
      Decision Log. If Codex cannot reach its transcript from the hook, Codex keeps the platform
      default and the gap goes in the harness docs.
- [ ] Add the `paired-skill-gate` capability: `HARNESS_CAPABILITIES` and
      `CAPABILITY_REQUIRED_METHODS` in `scripts/harnesses/contract.mjs`, the enum in
      `scripts/harnesses/provider-manifest.schema.json`, and the declaring providers'
      `provider.json`.
- [ ] Add the platform module under `modules/plan-suite/` and `roborepo plans skill-gate --harness <id>`:
      `scripts/cli/plans-skill-gate.mjs`, its command definition beside
      `plans-session-title.command.json`, and the case and usage line in `scripts/cli/plans-command.mjs`.
- [ ] Add the Claude adapter and the Codex adapter.
- [ ] Add the prefilter hook script and register it in `globals/packages/plan-suite/hooks-claude.json`
      and a new `hooks-codex.json`, with the `package.config.json` resource entries both need.
- [ ] Add `scripts/test/plans-skill-gate-check.mjs`, list it in `scripts/test/check-groups.json`, and
      extend `harness-manifest-check.mjs` and `hook-composition-check.mjs` for the new capability and
      hooks.
- [ ] Update the docs under Documentation impact.

## Validation

| Check | Proves |
| --- | --- |
| `node scripts/test/plans-skill-gate-check.mjs` | With fixture hook payloads and transcripts for each harness: missing required skill → deny naming it; all loaded → allow; non-gated command → allow without reading the transcript; no lifecycle skill loaded → allow; provider without the capability → allow; malformed input or unreadable transcript → silent allow; prefilter exits 0 without starting `roborepo` for a non-plans command |
| `node scripts/test/harness-manifest-check.mjs` | Claude and Codex declare `paired-skill-gate` with complete adapters |
| `node scripts/test/hook-composition-check.mjs` | Both harnesses' generated hooks include the prefilter on shell `PreToolUse` |
| `npm run check` | The new check runs in the gate, and the install, drift, and generated-output checks accept the new hook files and capability (the tier for harness config) |
| Prefilter cost, measured as in Current behavior | A non-plans Bash call adds no more than one bare Node start |
| Live run by hand in a Claude session: invoke `/plan-promote` on a scratch backlog plan, skip loading `test-harness`, then run `roborepo plans promote <plan>`; load it and rerun | The first run is refused with a reason naming `plan-promote` and `test-harness`; the rerun proceeds. Later automated by the eval suite planned in `0jped168` |

## Risks

- **Rubber-stamp retry.** After a refusal an agent can load the skills and rerun without rechecking
  its work. The refusal text asks for a recheck; the `/plan-review` Validator is the backstop.
- **Late enforcement.** The gate fires at commit time, after most work is done.
- **Long sessions widen the set.** A session that ran `/plan-execute` earlier and now runs
  `/plan-write` is still held to `plan-execute`'s `Always` rows. Those skills are already loaded in
  such a session, so the refusal should not fire in practice.
- **Codex false allow.** Broad detection lets a command that merely names a `SKILL.md` path count as
  a load. Accepted; see Proposed design.

## Open questions

None.

## Decision Log

- 2026-12-07 (promotion): Codex adapter is in scope. Codex `PreToolUse` already denies shell
  commands in `globals/harnesses/codex/hooks/protected-branch-push.mjs`, which settles the former
  open question.
- 2026-12-07 (promotion): A prefilter script fronts `roborepo plans skill-gate`. The measured
  `roborepo` start (0.24 s) on every Bash call was the cost the plan's latency risk anticipated.
- 2026-12-07 (promotion): Codex counts any shell command naming a `SKILL.md` path as a load, rather
  than reusing the skill-reference observer's `sed -n`-only detection.

## Documentation impact

- `docs/user/reference/claude-hooks.md` and `docs/user/reference/codex-hooks.md`: the new
  `PreToolUse` hook.
- `docs/user/reference/roborepo-cli.md`: list `plans skill-gate` beside `plans session-title`.
- `docs/internal/harness-provider-interface.md`: the `paired-skill-gate` capability.
- `docs/user/guides/harnesses/supported-harnesses.md`: which harnesses have the gate.
