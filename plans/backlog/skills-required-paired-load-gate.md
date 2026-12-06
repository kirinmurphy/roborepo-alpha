---
id: kw3zm7a0
next_action: "Wait. Start this plan only if, after Agents Load Every Required Paired Skill (7bedr7ra) lands, a skills-loaded line shows a lifecycle command skipping an Always requires row, or the owner asks for the gate regardless. Then run /plan-promote, beginning with the spike."
blocked_by: []
depends_on: ["7bedr7ra"]
related: ["0jped168"]
reviewed_commit: b018e16e
worktree:
---

# Commit-Time Gate for Required Paired Skills

## Summary

[[7bedr7ra]] makes every `requires` row on a plan-suite lifecycle skill load `Always` or at a named
step, and opens each skill with a `Load first:` line. That is wording: an agent can still decide to
skip a load, as one did during `/plan-promote` on `k3tgtn8s`. This plan adds a deterministic
backstop. A `PreToolUse` hook refuses the lifecycle-committing `roborepo plans` commands until every
`Always` required skill of the running lifecycle skill has been loaded in the session. Platform code
derives the required set from `SKILL.md`; each harness provider reads its own transcript and writes
its own refusal. A harness whose provider has no adapter keeps the platform default: no gate.

This plan was split from [[7bedr7ra]] on 2026-12-06 so that plan could close on its own. It starts
only if a skip recurs after that plan lands, or the owner asks for it.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Lifecycle-committing command | A `roborepo plans` subcommand that writes the plan store: `save`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`, `approve` |
| Provider adapter | Harness-specific code under `scripts/harnesses/<harness>/`, exposed through a capability declared in `scripts/harnesses/contract.mjs` |

### Current behavior

- `roborepo plans session-title --harness <id>` is the existing pattern for a plan-suite hook: the
  CLI command in `scripts/cli/plans-session-title.mjs` holds the platform logic, checks the
  provider's `session-title` capability, and calls `provider.adapters.sessionTitle` for the
  harness-specific input and output. Codex declares no such capability, so it gets no title.
- `globals/system/hooks/claude/protected-branch-push.mjs` is prior art for a `PreToolUse` hook that
  denies a Bash command.
- `globals/packages/skill-visibility/` observes skill reference reads after the fact and never
  blocks.
- `modules/plan-suite/index.mjs` already imports from `scripts/cli/` (`markdown-render.mjs`), so a
  `modules/plan-suite/` file may import `pairedSkillRows` from
  `scripts/cli/skill-package-boundaries.mjs` without breaking an existing layering rule.

## Goals

- In a Claude session, a lifecycle-committing `roborepo plans` command is refused while a running
  lifecycle skill's `Always` required skills are not loaded, and the refusal names them.
- Harness-specific logic lives only in provider adapters; a provider without the capability runs no
  gate.

## Non-goals

- Gating anchored rows. The gate cannot see which mode or step the agent is in, so it enforces
  `Always` rows only.
- A Codex gate adapter if the spike shows Codex cannot deny a shell command from `PreToolUse`.

## Proposed design

```mermaid
sequenceDiagram
  participant Agent
  participant Harness
  participant Gate as roborepo plans skill-gate
  participant Adapter as Provider adapter
  participant Skills as SKILL.md tables
  Agent->>Harness: runs Bash "roborepo plans promote <plan>"
  Harness->>Gate: sends PreToolUse hook input on stdin
  Gate->>Gate: exits 0 unless the command is lifecycle-committing
  Gate->>Adapter: asks for the command and loaded skills
  Adapter-->>Gate: returns command and loaded skill names
  Gate->>Skills: reads Always requires rows of each loaded lifecycle skill
  Gate-->>Harness: allows, or returns the adapter's deny output naming missing skills
  Harness-->>Agent: runs the command, or shows the refusal reason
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

- **Platform default.** A provider without the capability gets no gate. The command exits 0 silently.
- **Which skills count as running.** Any lifecycle skill loaded in the session. The required set is the
  union of their `Always` `requires` rows. A session that loaded no lifecycle skill (a person running
  `roborepo plans save` by hand) is never gated.
- **Refusal text.** Names the lifecycle skill and each missing skill, and says to load them and recheck
  the work this command records against them before rerunning.
- **Fail open.** A malformed payload, an unreadable transcript, or a parse error exits 0 with no output.
  A broken gate must never block the plan store.
- **Cost.** The hook runs on every Bash call. The command filter runs before any file read, so a
  non-plans command pays only the process start of `roborepo`. The spike measures that start time.

## Implementation checklist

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
| `node scripts/test/plans-skill-gate-check.mjs` | With fixture hook payloads and transcripts: missing required skill → deny naming it; all loaded → allow; non-gated command → allow without reading the transcript; no lifecycle skill loaded → allow; provider without the capability → allow; malformed input → silent allow |
| `npm run check` | Repository health after hook registration (the tier for harness config) |
| Live run, by hand or in the eval suite planned by `0jped168` | A Claude session that skips a required skill has `roborepo plans promote` refused |

## Risks

- **Rubber-stamp retry.** After a refusal an agent can load the skills and rerun without rechecking
  its work. The refusal text asks for a recheck; the `/plan-review` Validator is the backstop.
- **Hook latency.** A `PreToolUse` Bash hook adds a process start to every Bash call. If the spike shows
  it is noticeable, the hook needs a cheaper filter before invoking `roborepo`.
- **Late enforcement.** The gate fires at commit time, after most work is done.

## Open questions

1. **Codex gate.** If Codex `PreToolUse` cannot deny a shell command, Codex keeps the platform default
   (no gate) and the plan records it as a known gap rather than adding a Codex-specific workaround.
   Recommendation: accept the gap.

## Documentation impact

- `docs/user/reference/claude-hooks.md` and `docs/user/reference/roborepo-cli.md`: list
  `plans skill-gate` beside `plans session-title`.
- `docs/internal/harness-provider-interface.md`: the `paired-skill-gate` capability.
- `docs/user/guides/harnesses/supported-harnesses.md`: which harnesses have the gate.
