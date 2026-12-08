---
id: 57sy12d1
next_action: Run /plan-promote on this plan once "Count Tokens Once and Record Context Size on Every Capture" (b0i6t311) has merged; the first build step is confirming in a live session of each harness that the permission hook runs
blocked_by: []
depends_on: ["b0i6t311"]
related: ["j5rvawzh", "nl40n9vr", "k8mngttv"]
reviewed_commit:
worktree:
---

# Record Permission Requests in Telemetry

## Summary

The owner wants the Tokens page to show changes that make an agent need them less often, beside
the changes that cut token use. One such change is pre-approving a command the harness keeps
asking about. Nothing records those requests today, so nobody knows how often they happen or
for which commands.

This plan records each permission request as a telemetry capture, in Claude Code and Codex, with
enough readable text to name the command later. It builds no action and changes no page. Once captures
exist, the counts decide whether an action is worth designing.

## Context

The owner's rule for the Tokens page is that actions come first and data supports them: a row
exists only when there is something the reader can do and a figure that says it is worth doing.
Plan [[j5rvawzh]] builds that page. Its "Later actions" table lists "Pre-approve commands you
always allow" and says what it needs first: a capture of permission requests.

This plan first set out to build a different action, "put an instruction you keep typing into
your rules". A check of the owner's captures showed that action would be nearly empty, and the
owner chose to record permission requests instead. Current state says why, in brief.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool |
| Spool | The local files captures are appended to, one per harness |
| Hook event | A named moment at which a harness runs the commands configured for it, such as `PostToolUse` |
| Hook fragment | A package's file listing the hook commands it adds to a harness |
| Permission request | A tool call the harness will not run without approval. A hook, an automated reviewer or the user can answer it |
| Permission prompt | A permission request shown to the user |
| Follow-up prompt | A prompt the user submitted after a session's first prompt |
| Rules | The standing instructions a harness loads into every session |
| Command words | The readable start of a shell command that this plan records, such as `git push` |
| Later actions | The table in [[j5rvawzh]] of actions that page does not build yet, each with what it needs first |

## Goals

- Every permission request in Claude Code or Codex writes one capture. The third provider,
  Gemini, has no telemetry hook fragment and is not covered.
- A request's capture names its command well enough to write an allow rule from it, without
  storing the command.
- Counts of tool calls and of test runs do not change: a request is neither.
- The decision each harness makes about the request is left exactly as it is.

## Non-goals

- An action row, a metric or any page change. Those wait for the counts.
- Recording who answered a request, or how. No hook event reports it.
- Recording whether the user saw a prompt. Claude Code documents a signal for it and no
  equivalent was found for Codex, so it would not compare across harnesses.
- The repeated-instruction action, which Current state explains was dropped.

## Current state

Code was read on branch `telemetry-tokens-action-first-page` at `6979a0a9`.

### How a capture is written

Each harness's hook fragment (`globals/packages/telemetry/hooks-claude.json`,
`hooks-codex.json`) lists five events: `SessionStart`, `PreToolUse`, `PostToolUse`,
`UserPromptSubmit` and `Stop`. Each runs `roborepo telemetry capture --harness <id> --event
<name>`, which reads the hook's payload and appends one record. `telemetryCaptureCommand` in
`scripts/cli/telemetry-capture.mjs` builds that record the same way for every event, and
contains no write to standard output.

| Part of the record | What it holds today |
| --- | --- |
| `event` | The name passed with `--event` |
| `tool` | Tool name; for an input with a `command` field its hash, length and line count; for a file tool the path's hash and its extension |
| `operation` | For the shell tools named in `SHELL_TOOL_NAMES`, a category such as `test` or `git`, from `classifyCommand` in `scripts/cli/telemetry-classify.mjs` |
| Session activity | `updateSessionActivity` keeps per-session state, such as which capture started the last test run, and reads `operation` to do it |
| `call_id` | The harness's id for the tool call. Without one, `derivedCallId` builds an id from a per-session counter that only `PreToolUse` advances |

No record holds a command's text. A comment in the capture code states the rule: raw command
text never leaves the function.

Readers treat captures in two ways:

| Reader behavior | Where | Effect of a new event |
| --- | --- | --- |
| Counts tool calls from `PostToolUse` captures only | `calls.total_tools` and its siblings in `scripts/cli/telemetry-metrics.mjs`; `telemetry-oracle-findings.mjs` | None |
| Counts every capture that has an `operation`, whatever its event | The test metrics in `scripts/cli/telemetry-metrics.mjs`, such as `test.full_suite_calls_per_session`; `scripts/cli/telemetry-analysis/rows.mjs` | A request carrying an `operation` would be counted as a test run |

Three readers tally every capture, whatever its event. A tool call already appears in them
once per capture it produced, so a request adds one more:

| Reader | Tally |
| --- | --- |
| The `tools/events` list of `roborepo telemetry report`, in `scripts/cli/telemetry.mjs` | Captures per tool name |
| `cohortStats` in `scripts/cli/telemetry-analysis/spikes.mjs` | `mcp_rate`, the share of captures whose tool is an MCP tool |
| `scripts/cli/telemetry-analysis/capture-index.mjs` | Tokens per tool name and per event name |

The rest of `scripts/cli/telemetry-analysis/` was not read line by line.

Shell commands reach hooks under more than one tool name and input field.
`SHELL_TOOL_NAMES` holds `Bash` and `run_shell_command`. The existing Codex permission hook
matches `Bash`, `exec_command`, `shell`, `local_shell` and `bash`, and reads the command from
`command` or `cmd`. Codex's `apply_patch` carries patch text in `command` and is not a shell
tool, as a comment in the classifier says.

### How the hooks reach a harness

| Route | Code |
| --- | --- |
| Enabling the `telemetry` package | `globals/packages/telemetry/package.config.json` lists both fragments as `hooks` resources |
| The telemetry-only install | `wireCaptureHooks` in each provider (`scripts/harnesses/claude/index.mjs`, `scripts/harnesses/codex/index.mjs`) merges the same fragment |

Codex runs a hook only after the user reviews and trusts it, as
`docs/user/reference/codex-hooks.md` describes. `scripts/test/hook-review-cli-check.mjs` checks
that flow for the five telemetry hooks.

Whether `roborepo update` adds a new hook to an install that already has telemetry on was not
checked.

### What each harness reports about a permission request

Read on 2026-12-07 from each harness's hook documentation, and for Codex its source.
Nothing was run against a live harness.

| Question | Claude Code | Codex |
| --- | --- | --- |
| Hook event for a permission request | `PermissionRequest` | `PermissionRequest` |
| When it fires | When the harness is about to ask the user, or would deny a call that cannot prompt | In the approval path, before a hook, an automated reviewer or the user answers |
| What it carries | Tool name and tool input | Tool name and tool input |
| An id for the tool call | None documented | Not checked |
| Sign that the user saw a prompt | A `Notification` event of type `permission_prompt` | None found |
| The user's answer | Not reported by a hook event | Not reported by a hook event |

Sources: `https://code.claude.com/docs/en/hooks`; `https://learn.chatgpt.com/docs/hooks` and
`codex-rs/protocol/src/protocol.rs` in the `openai/codex` repository.

Two things follow. A request is not always a prompt, because a hook or a reviewer may answer it
before the user sees anything. And the answer is not recorded, though it may be inferable: a
`PostToolUse` capture exists only for a call that ran.

Both project inventories already list the event name
(`scripts/harnesses/claude/project-inventory.mjs`, `scripts/harnesses/codex/project-inventory.mjs`).

### The hook already on this event

`globals/harnesses/codex/hooks-codex.json` registers
`globals/harnesses/codex/hooks/permission-check.mjs` on `PermissionRequest` for shell tools. It
approves verified pushes and denies forbidden requests itself, as
`docs/internal/hooks-internals.md` describes. `scripts/test/codex-command-permission-check.mjs`
checks it with a hand-built payload and does not run the harness.

A telemetry hook on the same event would run beside that one, and would see requests that hook
answers.

### Why the repeated-instruction action was dropped

A check of the owner's spool on 2026-12-07 grouped prompts by session, dropped each session's
first, and counted how often the same text recurred. Across 221 sessions and 784 follow-up
prompts, six texts of 12 characters or more appeared in two or more sessions, submitted 14 times
in all. That is too little to build an action on.

## Proposed design

A permission request becomes a sixth capture event. It goes through the code every other event
uses, and adds one field.

```mermaid
sequenceDiagram
    participant H as Harness
    participant T as Telemetry hook
    participant S as Spool
    H->>T: PreToolUse (tool, input)
    T->>S: capture
    H->>T: PermissionRequest (tool, input)
    T->>S: capture with command words
    Note over H: a hook, a reviewer or the user answers
    H->>T: PostToolUse, only if the call ran
    T->>S: capture
```

The order of the first two events is what the documentation implies. Confirming it is the
first build step.

Claude Code and Codex use the same event name, as they do for the five existing events, so
platform code compares one string and names no harness.

### Hook registration

Each fragment gains one entry for `PermissionRequest` with an empty matcher, so it covers every
tool:

```text
roborepo telemetry capture --harness <id> --event PermissionRequest
```

The Codex entry carries the status message `RoboRepo: telemetry permission request` and a line
under `_descriptions`, as its five siblings do.

The hook is meant to print nothing and exit 0, so that the decision stays with whatever answers
the request today. `telemetryCaptureCommand` has no write to standard output, and the
`capture` case in `scripts/cli/telemetry.mjs` only returns its result; the code that runs
before that case was not read. The second live check covers both that and how each harness
treats a silent hook on this event.

### What the capture holds

The record keeps its current shape. Three parts behave differently on this event:

| Part | On a permission request |
| --- | --- |
| `tool.command_words` | New. The command words of a shell command, as one string; null on every other event and for tools that are not shell tools |
| `operation` | Null. Readers count any capture with an `operation` as a run of that command, and session activity would take the request for the start of a test run |
| `call_id` | The harness's id when the payload has one. Without one it is null, unless the live check shows `PreToolUse` also arrives without an id; then the derived id matches the call's own and is kept |

Because `operation` is null, `updateSessionActivity` treats a request as it treats a `Stop`:
no test or edit state changes. The tool name, the command hash and the file extension are filled as they are
today.

### Command words

The owner chose to keep the first two words of a command in the clear. That is the first
readable command text telemetry stores, so the rule is narrow. Only the first part of a command
is read: the text before the first `&&`, `||`, `;` or line break, after any `cd` parts are
dropped. Leading variable assignments such as `NODE_ENV=test` are skipped. An assignment whose
value contains a quote ends the reading, and `(other)` is recorded: a quoted value can hold
spaces or a `;`, and what follows it cannot be told from a program name. If nothing is left to
read, `(other)` is recorded.

| First word of that part | Recorded |
| --- | --- |
| Only letters, digits, dots, underscores and hyphens | The word itself: `git`, `npm`, `echo` |
| Contains a `/` | `(path)` and the extension, if any: `./bin/deploy-prod.sh` becomes `(path).sh` |
| Anything else, such as a quoted word or `$(...)` | `(other)` |

The second word is added only when both hold: the first word is on a fixed list of programs
that take subcommands, and the second word is lowercase letters, digits and hyphens starting
with a letter. The list starts as `git`, `gh`, `npm`, `docker`, `kubectl`, `cargo`, `go`, `brew` and
`roborepo`. A program whose second word can be a file or a project's own script name is never
on it: `node`, `python` and `bash`, and also `yarn`, `pnpm` and `bun`, which run a script named
directly after them. That keeps `git push` and drops an option such as `--git-dir=/path`.

| Command | `command_words` |
| --- | --- |
| `git push origin feature/x` | `git push` |
| `cd app && npm run build -- --prod` | `npm run` |
| `echo super-secret-token-xyz` | `echo` |
| `./bin/deploy-prod.sh staging` | `(path).sh` |
| `git --git-dir=/Users/x/client push` | `git` |
| `echo "a; SECRET b" && git push` | `echo` |
| `MSG="deploy clientname now" ./x` | `(other)` |

Reading only the first part is deliberate. `commandSegments` in the classifier splits on `;`
and `&&` inside quotes too, so a later part can begin with an argument. The cost is that a
compound command is named by its first part alone.

The function is named `commandWords` and lives with its program list in
`scripts/cli/telemetry-classify.mjs`. That module is pure and the capture path already imports
it.

The words are recorded when the tool is a shell tool, with the command read from `command` or
`cmd`. The shell tool names for this purpose are a new constant, `SHELL_REQUEST_TOOL_NAMES`,
beside `SHELL_RESULT_TOOL_NAMES` in the classifier. It starts as `SHELL_TOOL_NAMES` plus the
names the existing permission hook matches, and is trimmed to the names the live check sees.
It is a list of tool names, as its two neighbors are, and `apply_patch` is never in it.

### Schema

The capture schema stays at version 3. The field is additive, and a record without it reads as
before. `validateCaptureV3` in `scripts/cli/telemetry-schemas/capture-schema-v3.mjs` gains one
check: `tool.command_words`, when present, is null or a string.

### Where the code goes

| File | Change |
| --- | --- |
| `globals/packages/telemetry/hooks-claude.json`, `hooks-codex.json` | One `PermissionRequest` entry each |
| `scripts/cli/telemetry-classify.mjs` | `commandWords`, its list of programs, and `SHELL_REQUEST_TOOL_NAMES` |
| `scripts/cli/telemetry-capture.mjs` | `toolMetadata` takes the event and fills `command_words`; `operation` is null on a request; `resolveCallId` follows the rule above |
| `portal/shared/hook-readiness-copy.js` | The pattern that formats hook names in notices gains the sixth name |
| `scripts/cli/telemetry-schemas/capture-schema-v3.mjs` | The one check above |

No reader of captures changes, and nothing goes through the provider contract. The three
per-capture tallies named under Current state gain the request's capture, as they gain every
capture; that is accepted.

### Reading the captures later

This plan builds no reader. The counts are taken once, by hand, after a week or more of
captures:

- requests per session, and the share of sessions with any;
- requests per `command_words` value, and per tool name for tools with no command;
- for each request, whether a `PostToolUse` capture for the same call follows it in the
  session: by `call_id` where the request has one, otherwise by tool name and command hash or
  path hash. One that does was approved by something. A command sent in `cmd` has no hash
  today, so those pair by tool name and order alone.

Those counts decide the "Pre-approve commands you always allow" row in [[j5rvawzh]]'s Later
actions table. Two decisions already made apply to it:

- **Interruption actions are not ranked against token actions.** An action sized in
  interruptions is shown in its own "Fewer interruptions" sub-list, under the token actions in
  that page's list of actions worth making now, ranked by count among its own kind.
- **One row per kind of action.** A kind that covers several subjects, such as several
  commands, is one row with the subjects listed in its detail. It is marked as tried once and
  judged once.

## Implementation checklist

- [ ] In a live session of each harness, register the hook by hand and confirm the four facts
      under Validation; stop and report if one fails
- [ ] Add `commandWords`, its program list and `SHELL_REQUEST_TOOL_NAMES` to
      `scripts/cli/telemetry-classify.mjs`, with the tool names trimmed to those the live check saw
- [ ] In `scripts/cli/telemetry-capture.mjs`, fill `tool.command_words`, null the request's
      `operation`, and apply the `call_id` rule
- [ ] Read the rest of `scripts/cli/telemetry-analysis/` and confirm nothing there counts a
      request as a tool call or a test run once its `operation` is null
- [ ] Add the sixth name to `portal/shared/hook-readiness-copy.js`
- [ ] Add the `command_words` check to `validateCaptureV3`
- [ ] Add the `PermissionRequest` entry to both hook fragments
- [ ] Confirm how an install that already has telemetry on receives the new hook, and that
      Codex's pending-review notice names it
- [ ] Extend the checks listed under Validation
- [ ] Update the documents listed under Documentation impact

## Validation

Confirmed first, in a real session of each harness, because the design rests on documentation:

- the hook runs for a request the user is then shown, and for one another hook answers;
- a hook that prints nothing leaves the request's outcome unchanged, including beside
  `permission-check.mjs`;
- the order of `PreToolUse`, `PermissionRequest` and `PostToolUse` captures for one call, and
  whether each carries the harness's id for it;
- the tool name and input field each harness sends for a shell command.

Automated:

- `scripts/test/telemetry-classify-check.mjs`: `commandWords` returns the seven results in the
  table above, `node` for `node build`, `(other)` for a first word in quotes, and `(path)` for a path with no extension.
- `scripts/test/telemetry-capture-v3-check.mjs`:
  - a `PermissionRequest` payload with a shell command writes one record with that event and
    the expected `command_words`;
  - the spool file does not contain `super-secret-token-xyz` after a request for
    `echo super-secret-token-xyz`;
  - the spool file does not contain `SECRET` after a request for `echo "a; SECRET b"`;
  - a request for `npm test` has a null `operation`, and the `PostToolUse` record that follows
    reports the same `edit_since_last_test` as it does with no request between;
  - a request with a harness id keeps it; one without follows whichever `call_id` rule the
    live check settled;
  - a `PreToolUse` record for the same command has a null `command_words`;
  - a request for a file tool, and one for `apply_patch`, has a null `command_words`;
  - a request whose command arrives in `cmd` has its words.
- `scripts/test/telemetry-schemas-check.mjs`: a record without the field validates; one whose
  `command_words` is a list is refused.
- `scripts/test/telemetry-metrics-check.mjs`: `calls.total_tools` and
  `test.full_suite_calls_per_session` are the same for a session with and without a
  `PermissionRequest` capture between a test call's two captures.
- `scripts/test/hook-review-cli-check.mjs`: six telemetry hooks are installed, named and
  reviewed where it now expects five.
- `node scripts/test/run-checks.mjs --filter telemetry` and
  `node scripts/test/run-checks.mjs --filter hook` pass.
- `bash scripts/doctor.sh --quiet` passes.
- No check imports `portal/shared/hook-readiness-copy.js`. Its change is confirmed by eye: the
  pending-review notice shows the sixth hook name in code style.
- The change adds an installed hook and a capture field, so CI's full gate decides; it is not
  rerun locally.

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/reference/telemetry.md` | The Capture section lists the sixth event and what a permission request keeps. Its "never a raw command" lines and the Privacy table's "Shell commands" row are reworded to match |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` | The telemetry row lists the sixth event |
| `docs/internal/hooks-internals.md` | Both "Telemetry capture" headings and the list of events the repo config uses; a line that the telemetry hook on `PermissionRequest` answers nothing |

Two code comments change with the code: "the 5 capture hooks" in `scripts/cli/telemetry.mjs`,
and the note in `telemetry-capture.mjs` that command text never leaves the function.

## Risks

- **The hook delays every prompt.** The capture runs before the harness shows the request.
  Mitigation: it is the same command that already runs before every tool call; the live check
  notes whether the wait is noticeable.
- **A silent hook might still change the outcome.** Mitigation: the second live confirmation,
  made before any code is written.
- **Command words can reveal more than intended.** A program name made of plain characters is
  kept as typed, so an unusual program name is readable. Mitigation: only the first part of a
  command is read, the second word must be a listed program's subcommand, a path keeps only
  its extension, and two checks look for a known argument in the spool file.
- **A new capture between a call's two captures moves token deltas.** Tokens used since the
  previous capture land on the request's record, not on the `PostToolUse` one. Session totals
  are unchanged; a reader that attributes a delta to the capture's tool sees the same tool.
  Mitigation: this plan follows [[b0i6t311]], which settles how deltas are counted, and the
  checklist has the remaining readers read before the hook is added.
- **Codex users must trust one more hook.** Until they do, that harness records no requests.
  Mitigation: the existing pending-review notice; the checklist confirms it names the new hook.
- **Counts include requests the user never saw.** Mitigation: the later reading reports
  requests, not prompts, and says so.

## Open questions

None. The first live check may reopen the design; the checklist says to stop and report if it
does.

## Decision Log

- 2026-12-06: Drafted at the owner's request, after they named two aims beyond token use: the
  agent needing them less, and differences in behavior across harnesses.
- 2026-12-07: The owner accepted four recommendations: a separate sub-list for interruption
  actions; building the repeated-instruction action first; leaving permission-prompt capture
  unchecked; and, for the harness-difference candidate in [[j5rvawzh]]'s Later actions table,
  treating two sessions as comparable when they are in the same repo.
- 2026-12-07: One row covers all subjects of a kind, by the owner's decision.
- 2026-12-07: The repeated-instruction action is dropped. The recommendation to build it first
  rested on the data being captured, not on the pattern being present, and the measure above
  shows it is nearly absent.
- 2026-12-07: Parked by the owner's decision, with the permission-prompt check recorded.
- 2026-12-08: The owner decided to record permission requests, and to look at the counts before
  any action is designed. The plan was retitled from "Find an Action That Makes the Agent Need
  You Less" and now builds the capture alone.
- 2026-12-08: The owner chose to keep a command's first two words in the clear on a permission
  request, over keeping nothing readable. This design narrows that to the first part of a
  command and to listed programs for the second word, so an argument such as a token is not
  kept.
- 2026-12-08: Depends on [[b0i6t311]] and no longer on [[j5rvawzh]]. Both this plan and that
  one change the capture code, and this one touches no page.
