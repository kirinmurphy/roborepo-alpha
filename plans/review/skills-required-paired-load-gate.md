---
id: kw3zm7a0
next_action: "Approved at 78db855a and pull request #139 is marked ready; merge it, then run /plan-close."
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
| `scripts/harnesses/codex/` adapter | Codex provider | Finds the transcript from the payload (falling back to `locateTranscript`); a skill counts as loaded when a person picks it by name, or when any earlier shell command's text names `<skills root>/<skill>/SKILL.md`; writes the deny output in the shape `protected-branch-push.mjs` uses |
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

- [x] Spike: confirm a Claude transcript still lists earlier `Skill` calls and slash-command prompts
      after context compaction; confirm what a Codex `PreToolUse` payload carries to find the
      session transcript, and that an earlier `SKILL.md` read appears in it. Record the results in the
      Decision Log. If Codex cannot reach its transcript from the hook, Codex keeps the platform
      default and the gap goes in the harness docs.
- [x] Add the `paired-skill-gate` capability: `HARNESS_CAPABILITIES` and
      `CAPABILITY_REQUIRED_METHODS` in `scripts/harnesses/contract.mjs`, the enum in
      `scripts/harnesses/provider-manifest.schema.json`, and the declaring providers'
      `provider.json`.
- [x] Add the platform module under `modules/plan-suite/` and `roborepo plans skill-gate --harness <id>`:
      `scripts/cli/plans-skill-gate.mjs`, its command definition beside
      `plans-session-title.command.json`, and the case and usage line in `scripts/cli/plans-command.mjs`.
- [x] Add the Claude adapter and the Codex adapter.
- [x] Add the prefilter hook script and register it in `globals/packages/plan-suite/hooks-claude.json`
      and a new `hooks-codex.json`, with the `package.config.json` resource entries both need.
- [x] Add `scripts/test/plans-skill-gate-check.mjs`, list it in `scripts/test/check-groups.json`, and
      extend `harness-manifest-check.mjs` and `hook-composition-check.mjs` for the new capability and
      hooks.
- [x] Update the docs under Documentation impact.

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
- 2026-12-07 (spike): Claude keeps earlier loads after compaction. A compacted transcript
  (2d98b668) holds a `Skill` call at line 33, before its `compact_boundary` record at line 1255:
  the file is appended to and never rewritten. A typed slash command is a user record whose string
  content carries `<command-name>/plan-close</command-name>`. Transcripts also hold
  `api-request-shape` and `api-request-blob` records that repeat the system prompt and tool calls,
  so the adapter reads only `assistant` tool_use blocks and the text of `user` records, never tool
  results.
- 2026-12-07 (spike): Codex can reach its transcript from the hook. Live telemetry capture for Codex
  reads real token counts through the hook input's `transcript_path`, and rollouts record skill
  reads as `function_call` (`exec_command`) or `custom_tool_call` (`exec`) records whose arguments
  name `~/.codex/skills/<name>/SKILL.md`. Codex stays in scope; the adapter falls back to the
  provider's `locate(session_id)` when the path is missing. No local rollout showed how Codex
  records a skill a person invoked by name, so such a load counts only once the agent reads the
  file; see Not tested.
- 2026-12-07: The required set is read from the plan-suite package's own skill sources, located
  relative to the module, and the gated subcommands are `save`, `approve`, and every transition in
  the lifecycle manifest, so neither list is hard-coded. Alternative: the installed copies under
  `~/.roborepo/skills`; rejected because the package source ships with the CLI that reads it.
- 2026-12-07: One prefilter script, `globals/packages/plan-suite/hooks/plan-skill-gate.mjs`, is
  installed for both harnesses and takes the harness id as its argument. It loads
  `node:child_process` only on the plans path; with it loaded eagerly a non-plans call measured
  about one extra Node start. Alternative: a copy per harness, as skill-visibility does; rejected
  because the two copies would be identical.
- 2026-12-07: `harnessArg` and stdin reading moved from `plans-session-title.mjs` to
  `scripts/cli/hook-command-input.mjs`, shared by both hook commands.
- 2026-12-07: A shell argv command (`["bash", "-lc", "<script>"]`) is read as its script, so a
  Codex call wrapped in a shell is still checked.
- 2026-12-07 (review, user decision): Codex counts a skill picked by name (`$<skill>`) as loaded.
  The live run showed Codex then adds the skill's text as a message and the agent never reads the
  file, so the gate saw no plan command in the session and refused nothing. The user chose to fix
  it in this plan rather than accept it or follow up separately. The adapter matches the message
  Codex adds, which opens with `<skill><name>…</name>`, not the person's mention. This replaces
  the spike entry's "counts only once the agent reads the file".

## Not tested

- [x] A non-plans Bash call costs no more than one bare Node start. — Verified by agent 2026-12-07
      at 7678d346: 31 interleaved runs of the prefilter with `npm test` hook input against
      `node -e ''` → median 146 ms vs 154 ms.
- [x] The gate reads real Claude transcripts correctly. — Verified by agent 2026-12-07 at 7678d346:
      `roborepo plans skill-gate --harness claude` (this branch's CLI) with a `plans submit` payload
      against four real transcripts → this session (all required skills loaded), a `/plan-promote`
      session, and a security-audit session allowed; an older session that ran `/plan-close` and
      `/plan-review` without their required skills refused, naming implementation-review,
      test-harness, technical-writing, and code-style.
- [x] Live Claude run. Steps: with plan-suite on and this branch installed (`roborepo update` from
      the branch's checkout), start a new Claude session, run `/plan-promote <scratch backlog plan>`,
      do not load `test-harness`, and ask the agent to run `roborepo plans promote <plan> --json`.
      Expected: the command is refused with a reason naming `plan-promote` and `test-harness`. Then
      load `test-harness` and rerun; expected: the promote runs. Needs a person: it installs this
      branch's hooks into the machine-wide Claude config and drives a new interactive session.
      — Verified by agent 2026-12-07 at 1c0e41cb: the user installed the branch (`roborepo` linked
      to the branch's checkout, then `roborepo update`) and asked for the run in a new Claude
      session. With only `plan-promote` loaded, `roborepo plans promote gate-check-no-such-plan
      --json` → refused by the hook: "plan-promote requires technical-writing, test-harness,
      code-style". After loading those three, the same command → ran and printed `PLAN_NOT_FOUND`.
      A plan name that does not exist stood in for the scratch backlog plan, so the store could
      not change.
      — Repeated by agent 2026-12-07 at e64105fa, after the parse and prefilter changed, in a new
      Claude session with the installed hook identical to the branch's: the plain promote and
      `bash -lc 'roborepo plans promote …'` → both refused with the same reason; `echo 'note;
      roborepo plans promote …'` → ran and echoed its text; after loading the three skills, the
      plain promote → ran and printed `PLAN_NOT_FOUND`.
- [x] Live Codex run. Steps: the same as the Claude run, in a new Codex session, after approving the
      new "RoboRepo: plan skill gate" hook in Codex's hook review screen. Expected: the same
      refusal, and the promote runs once the agent reads `test-harness`'s SKILL.md. Repeat the
      refused promote through Codex's code-mode `exec` tool (a script calling
      `tools.exec_command`) and note whether the gate fires there too. Also note whether invoking a
      skill by name in Codex, without a shell read, counts as loading it.
      Needs a person: Codex hook trust is approved only by the user, in Codex.
      Partly run by the user 2026-12-07 at 1c0e41cb, read by the agent from the session's rollout:
      after `cat ~/.codex/skills/plan-promote/SKILL.md`, `roborepo plans promote
      gate-check-no-such-plan --json` → "Command blocked by PreToolUse hook … plan-promote requires
      technical-writing, test-harness, code-style"; after a `cat` of those three SKILL.md files,
      the same command → ran and printed `PLAN_NOT_FOUND`. Every call went through the code-mode
      `exec` tool (`tools.exec_command`), so the gate fires there.
      Repeated by the user 2026-12-07 at e64105fa, after the parse and prefilter changed, read by
      the agent from the new session's rollout: the plain promote and `bash -lc 'roborepo plans
      promote …'` → both "Command blocked by PreToolUse hook … plan-promote requires
      technical-writing, test-harness, code-style"; after the `cat` of the three SKILL.md files,
      the plain promote → no hook refusal; the command started and Codex's own sandbox then
      stopped it ("Network access to 127.0.0.1 was blocked"), so it printed no `PLAN_NOT_FOUND`
      this time.
      By name — run by the user 2026-12-07 at e64105fa: `$plan-promote` picked in Codex's
      message box, then the promote. Codex records the invocation as a user message,
      `[$plan-promote](…/skills/plan-promote/SKILL.md)`, not as a tool call. The agent ran the
      gate (`skillGateHookOutput`, Codex adapter) against only that invocation's records from the
      rollout → loaded skills `[]`, no refusal. So invoking a skill by name does not count as a
      load; only a tool call that names the SKILL.md path does. (The live promote in that session
      printed `PLAN_NOT_FOUND`, which shows nothing by itself: the session had already read all
      four skill files.)
      That was the behavior at e64105fa. fd239c14 changed it: the same gate call against the same
      records → loaded skills `["plan-promote"]`, refused, naming technical-writing, test-harness,
      and code-style.
      — Run by the user 2026-12-07 at fd239c14, read by the agent from the rollout: a new Codex
      session, `$plan-promote` picked by name, no skill file read, one tool call, `roborepo plans
      promote gate-check-no-such-plan --json` → "Command blocked by PreToolUse hook … plan-promote
      requires technical-writing, test-harness, code-style".

## Review

### Findings
- [x] Codex `exec_command` sends its command as `tool_input.cmd`, which the Codex adapter did not
      read, so the gate never fired for Codex's main shell tool; the fixtures used `command` and
      hid it — fixed (67d5f37a)
- [x] The plan-suite guide described one hooks file and did not say the Paired Skills first column
      is enforced — fixed (67d5f37a)
- [x] The plan-suite guide said the whole first column is enforced, but `/plan-write`'s mode-tied
      loads are not — fixed (8ed65989)
- [x] A transcript line that parses to `null` threw in both adapters, so the gate failed open for
      the whole session; the Claude hooks reference also said every other command passes after one
      Node start, which is true only of commands that do not name `roborepo plans` — fixed in
      review (1c0e41cb)
- [x] The quote-aware command parse let an apostrophe in a `#` comment or a heredoc body open a
      quote that hid every later command, and held a heredoc that only mentioned a plans command
      in backticks or parentheses; the prefilter matched folder paths holding both words — fixed in
      review (f3a2fa78)
- [x] A here-string (`<<<`) opened a heredoc that hid every later line, and the test named for it
      did not test it — fixed in review (17a45a7e)
- [x] With its length limit removed (241e1233), the prefilter's separator pattern matched an escaped
      quote two ways, so about 30 quotes after `roborepo` stalled the hook past 10 seconds — fixed
      in review (c413131c)
- [x] In Codex, a plan command picked by name was never seen as loaded, so the gate refused nothing
      in such a session — decided by the user, fixed in review (fd239c14)

### Verification
- Validation pass 1 at 7678d346 (fresh-context subagent): 1 blocking, 1 actionable, both fixed
- Validation pass 2 at 67d5f37a (fresh-context subagent): 1 actionable, fixed; its note on
  subshell and `sudo` forms was also taken (8ed65989)
- Validation: clean on pass 3 at 8ed65989 (fresh-context subagent)
- CI at 8ef9130d failed `package-catalog-check.mjs`: it still expected plan-suite to ship one hooks
  file. Fixed in 0cffe4d3; CI at 0cffe4d3 then failed the same count in the portal UI test
  (`portal-ui.spec.mjs`), fixed in 45fc124a and passing locally.
- CI at 45fc124a: `check (ubuntu-latest)` and `windows-installer` passed.
- Base failure: `check (macos-latest)` was cancelled after 15 minutes with no runner and no steps
  run; `main`'s last four runs (1033aef3, 8d676be2, 247cd47e, ed8bc957) show the same.
- `package-catalog-check.mjs`, run locally against this machine's own home, stops earlier at
  "tighten should be last in Code Conventions" on `main` too, because it reads installed state; in a
  clean `HOME` it passes, and `main`'s CI passed it at 8d676be2
- Review 2026-12-07: `roborepo plans sync-base --base main` merged `main` (80f85424) cleanly as
  0ba3665d. On the merged result `plans-skill-gate-check.mjs`, `harness-manifest-check.mjs`, and
  `hook-composition-check.mjs` passed, and `package-catalog-check.mjs` passed in a clean `HOME`.
- Review Validator pass 1 at 0ba3665d (fresh-context subagent): no blocking or actionable findings;
  two of its notes were taken (1c0e41cb). Notes left as they are: shell forms the command parse
  does not recognise (`x=$(roborepo plans save …)`, a string `bash -lc '…'`) pass ungated, and
  quoted text or a heredoc body holding a plans command on its own line is read as that command.
- Review Validator pass 2 at 1c0e41cb (fresh-context subagent): clean; 70 malformed-line probes
  across both adapters, none threw.
- 2228fb46 rewrote the command parse (quote-aware splitting, `sh|bash|zsh -c` scripts, command
  substitution), loosened the prefilter for JSON-encoded quotes, tabs, and argv, and fixed the
  Codex argv script lookup, in answer to pull request feedback.
- Review Validator pass 3 at 2228fb46: 3 actionable, fixed (f3a2fa78). Pass 4 at f3a2fa78:
  1 actionable, fixed (17a45a7e). Pass 5 at 17a45a7e: clean. Notes left as they are: a `<<` shift
  in shell arithmetic is read as a heredoc opener; a program at a path named like a shell keyword
  (`./do`) is stepped over; options to prefix words (`sudo -u x`, `env -i`) are not.
- Review Validator pass 6 at 241e1233: 1 blocking (the stall above), already fixed in c413131c; the
  same pass ran the hook at e64105fa on 40 and 2,000,000 escaped quotes, tabs, and backslash runs,
  each in about 0.1 s. Its one unexplained 30 s run on 4,000,000 backslashes did not recur in its
  three reruns or in five more at e64105fa (about 0.1 s each). 28093257 and e64105fa changed only
  the hooks reference and a code comment.
- CI at e64105fa: `check (ubuntu-latest)`, `check (macos-latest)`, and `windows-installer` passed.
- Review Validator pass 7 at fd239c14, also covering c413131c and e64105fa: clean. Notes left as
  they are: a user message that begins exactly with the `<skill><name>plan-…</name>` header counts
  as a load; the by-name fixture has no non-array content or non-string text record.
- CI at fd239c147296a45432ed83d41396d550e529c2e3 (pull request 139, run 47934319490):
  `check (ubuntu-latest)`, `check (macos-latest)`, and `windows-installer` passed. The earlier
  macOS base failure (no runner) did not recur.
- `main` moved during review. `roborepo plans sync-base --base main` merged it
  (6d54fa60d71f4d94d9b93a6a82ef1bc3419215ec) cleanly as 78db855ae4c491f4d220edf6d76b2386fb9cc192.
  On the merged result `plans-skill-gate-check.mjs`, `harness-manifest-check.mjs`,
  `hook-composition-check.mjs`, and `plan-suite-skills-check.mjs` passed, and
  `package-catalog-check.mjs` passed in a clean `HOME`. A Validator pass over the five paths both
  sides changed found nothing.
- CI at 78db855ae4c491f4d220edf6d76b2386fb9cc192 (pull request 139): `check (ubuntu-latest)`,
  `check (macos-latest)`, and `windows-installer` passed.
- Approval 2026-12-07: asked "Do you approve the plan … at commit
  78db855ae4c491f4d220edf6d76b2386fb9cc192?" in the review session, the user answered "Approve".

### Result
- Status: complete
- Reviewed implementation commit: 78db855ae4c491f4d220edf6d76b2386fb9cc192
- Base commit: 6d54fa60d71f4d94d9b93a6a82ef1bc3419215ec

### Approval
- Decision: approved
- Reviewed implementation commit: 78db855ae4c491f4d220edf6d76b2386fb9cc192
- Confirmed by: human

## Documentation impact

- `docs/user/reference/claude-hooks.md` and `docs/user/reference/codex-hooks.md`: the new
  `PreToolUse` hook.
- `docs/user/reference/roborepo-cli.md`: list `plans skill-gate` beside `plans session-title`.
- `docs/internal/harness-provider-interface.md`: the `paired-skill-gate` capability.
- `docs/user/guides/harnesses/supported-harnesses.md`: which harnesses have the gate.

## Completion summary

In a Claude or Codex session, a command that writes the plan store (`roborepo plans save`,
`approve`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`) is now refused while a plan
command loaded in the session has not had every skill its Paired Skills table marks `requires` and
`Always` loaded too. The refusal names the plan command and each missing skill. A session that ran
no plan command is never held, and any error in the gate lets the command through. Shell commands
that do not name `roborepo plans` pay one Node start. Landed in main through
kirinmurphy/roborepo-alpha#139.

## Verification

- Landed: main d8ad5fa0017e5f7e12084f51f3863f9810178a49 (squash of kirinmurphy/roborepo-alpha#139);
  its tree is identical to the approved commit 78db855ae4c491f4d220edf6d76b2386fb9cc192
  (`git diff` between the two is empty).
- Absorbing commit: d8ad5fa0017e5f7e12084f51f3863f9810178a49
- Approved commit: 78db855ae4c491f4d220edf6d76b2386fb9cc192 (human); approval fresh, branch tip
  equals the approved commit, no authored commits after it.
- Gate: the CI push run on main at d8ad5fa0 (run 47979984790) passed `check (ubuntu-latest)`,
  `check (macos-latest)`, and `windows-installer`.
- Focused checks on main at d8ad5fa0, 2026-12-07: `node scripts/test/plans-skill-gate-check.mjs`,
  `node scripts/test/harness-manifest-check.mjs`, and `node scripts/test/hook-composition-check.mjs`
  exit 0.
- Docs of record checked against main: `claude-hooks.md` and `codex-hooks.md` (the plan skill gate
  rows), `roborepo-cli.md` and `plans-portal.md` (`plans skill-gate`),
  `harness-provider-interface.md` (the `paired-skill-gate` capability and its three methods),
  `supported-harnesses.md` (Claude and Codex both have the gate), `plan-suite.md` (two hooks files;
  the always-loaded column is enforced, the named-step column is not).
- Implementation review at close: no findings; the landed tree is the reviewed tree. Risk
  checkpoint touched: deployment config (the hook registrations in `hooks-claude.json`,
  `hooks-codex.json`, and `package.config.json`), checked against the docs and
  `hook-composition-check.mjs`.
- `## Not tested`: every entry was already checked off with evidence in review; none was run or
  changed at close.
- Not verified at close: the live Claude and Codex runs were not repeated on main; they stand on
  the review evidence at e64105fa and fd239c14, and the landed tree matches the approved one.
