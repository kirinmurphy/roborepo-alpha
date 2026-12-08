---
id: 57sy12d1
next_action: Parked. Decide whether to record permission requests in telemetry, the one interruption signal found to be capturable; if yes, run /plan-write on this plan to design that capture alone, and design an action only after seeing the counts
blocked_by: []
depends_on: ["j5rvawzh"]
related: ["b0i6t311", "nl40n9vr", "k8mngttv"]
reviewed_commit:
worktree:
---

# Find an Action That Makes the Agent Need You Less

## Summary

Plan [[j5rvawzh]] turns the Tokens page into a list of changes that cut token use. The owner
also wants the list to show changes that make an agent need them less often.

This plan is parked. It set out to build one such action, "put an instruction you keep typing
into your rules", and a check against the owner's captures showed that action would be nearly
empty. The plan now records that finding, what was learned about counting permission requests
instead, and the decisions the owner made along the way. It builds nothing until it is revised.

## Context

The owner's rule for the page is that actions come first and data supports them: a row exists
only when there is something the reader can do and a figure that says it is worth doing.

### Terms

| Term | Meaning |
| --- | --- |
| Capture | One record a harness hook writes to the telemetry spool |
| Action | One change the reader can make, shown as a row on the Tokens page with a size. Each has a kind, such as `long_sessions` |
| To do | The group on [[j5rvawzh]]'s list holding the actions worth making now |
| Change marker | A record that the user changed something at a moment, written when they mark an action as tried |
| Verdict | The result of comparing sessions before a change marker with sessions after it |
| Rules | The standing instructions a harness loads into every session |
| Follow-up prompt | A prompt the user submitted after a session's first prompt |
| Interruption | A moment the agent stopped and needed the user: a follow-up prompt, or a permission prompt |
| Permission request | A tool call the harness will not run without approval. A hook, an automated reviewer or the user can answer it |
| Permission prompt | A permission request shown to the user |
| Hook event | A named moment at which a harness runs the commands configured for it, such as `UserPromptSubmit` |
| Provider contract | `scripts/harnesses/contract.mjs`, through which platform code reaches a harness without naming it |

## Goals

- Record why the repeated-instruction action is not built.
- Record what is known about counting permission prompts, so the next revision starts from
  facts.
- Keep the owner's decisions about interruption actions where a later plan will find them.

## Non-goals

- Building any action, capture or page change. A revision of this plan does that.
- The token actions and the list itself, which belong to [[j5rvawzh]].

## Current state

Code was read on branch `telemetry-tokens-action-first-page` at `6979a0a9`.

### What captures record about prompts

`promptMetadata` in `scripts/cli/telemetry-capture.mjs` records, for each prompt submitted, its
length in characters, a hash of its exact text, and a preview of its first 200 characters. Both
harnesses' telemetry hooks include `UserPromptSubmit`
(`globals/packages/telemetry/hooks-claude.json`, `hooks-codex.json`).

### Finding: follow-up prompts rarely repeat

Measured on the owner's spool on 2026-12-07 with a throwaway script that was not kept. Its
method:

- Take every capture that carries a prompt hash, and group by session.
- Order each session's prompts by timestamp and drop the first. The rest are follow-up prompts.
- Count, for each text, the sessions it appears in and the times it was submitted.
- Exact match compares hashes. Loose match compares previews after lowercasing and replacing
  everything but letters, digits and spaces, for prompts of 200 characters or fewer, and leaves
  out one slash command by name.

| Measure | Result |
| --- | --- |
| Sessions with a captured prompt | 221 |
| Follow-up prompts | 784 |
| Median length of a follow-up prompt | 405 characters; 14% are under 40 |
| Follow-up prompts per session | Median 1; a tenth of sessions have 11 or more; the most is 42 |
| Exact texts in three or more sessions | 3: a slash command, "yes" and "pls contin" |
| Of those, at least 12 characters and not a slash command | 0 |
| Loose matches in three or more sessions, at least 12 characters | 1, submitted 4 times |
| Loose matches in two or more sessions, at least 12 characters | 6, each submitted 2 to 4 times |

The owner's follow-up prompts are long and specific to the work. At three sessions an action
built on repeated text has one entry. At two sessions it has six, among them requests to commit
and to run a plan command in a new session, which a rule could replace. Six texts submitted
14 times in all across 221 sessions is too little to build an action on.

The measure cannot see an instruction worded differently each time. Finding those needs the
full prompt text, which is not stored, and a comparison by meaning.

Follow-up prompts do concentrate in a few sessions. That says where the user was needed. It
does not say what to change, so it is not an action.

### Finding: permission requests can be counted; prompts and answers only in part

Read on 2026-12-07 from each harness's hook documentation, and for one harness its source.
Nothing was run against a live harness.

| Question | Claude Code | Codex |
| --- | --- | --- |
| Hook event for a permission request | `PermissionRequest` | `PermissionRequest` |
| When it fires | When the harness is about to ask the user, or would deny a call that cannot prompt | In the approval path, before a hook, an automated reviewer or the user answers |
| What it carries | Tool name and tool input | Tool name and tool input |
| Sign that the user saw a prompt | A `Notification` event of type `permission_prompt`, once the prompt has waited about six seconds | None found |
| The user's answer | Not reported by a hook event. `PermissionDenied` covers automatic denials only | Not reported by a hook event; the OpenTelemetry log has a decision event |

Sources: `https://code.claude.com/docs/en/hooks`; `https://learn.chatgpt.com/docs/hooks` and
`codex-rs/protocol/src/protocol.rs` in the `openai/codex` repository.

Three things follow:

- **Requests can be counted in both harnesses.** A request is not always a prompt: a hook or a
  reviewer may answer it before the user sees anything.
- **The answer may be inferable.** Telemetry already captures `PostToolUse`, which runs only
  after a tool call ran. A request followed by that capture for the same tool call was
  approved by someone. This pairing was not tried, and one harness's request event carries no
  call id to pair on.
- **Who answered is not known.** Neither the request nor the later capture says whether the
  user, a hook or a reviewer approved.

### What this repo already does with the event

The telemetry hooks do not listen for `PermissionRequest`. Another hook does:
`globals/harnesses/codex/hooks-codex.json` registers
`globals/harnesses/codex/hooks/permission-check.mjs` on it for shell tools. That hook approves
verified pushes and denies forbidden requests itself, as
`docs/internal/hooks-internals.md` describes, and
`scripts/test/codex-command-permission-check.mjs` checks it.

That check feeds the hook a hand-built payload and does not run the harness, so the repo does
not show the event firing in a live session. It does show that this project already answers
some requests in a hook, before the user would see them. A telemetry hook on the same event
would run beside that one.

## Proposed design

Nothing is proposed for building yet. This section holds the direction a revision would take
and the design decisions already made, so they are not worked out twice.

### Direction: record permission requests, then look

| Step | Sketch |
| --- | --- |
| Capture | The telemetry hooks listen for each harness's permission event, through the provider contract, and record the tool and a hash of its input |
| Look | Count requests per command on real sessions, and try the pairing with the later capture |
| Action, if the counts justify one | "Pre-approve commands you always allow": the commands requested most often, sized by how many times; the reader adds a command to the harness's list of allowed commands |

Such a row could show the command and the count. Unless the pairing works, it could not claim
the user approved each time, and the count would include requests a hook or reviewer answered.

Adding a hook event changes installed hooks and a capture schema. That reach is why this is a
revision of the plan and not a small change.

### Decided: interruption actions are not ranked against token actions

An action sized in interruptions is shown in its own "Fewer interruptions" sub-list under the
token actions in To do, ranked by count among its own kind. No conversion to tokens is
attempted.

### Decided: one row per kind of action

A kind of action that covers several subjects, such as several commands, is one row with the
subjects listed in its detail. It has one change marker and one verdict. [[j5rvawzh]]'s list
keeps one row per kind.

## Implementation checklist

- [ ] Revise this plan with the design for recording permission requests, or archive it

## Validation

This record builds nothing, so it has no checks of its own. A revision names them. It first
confirms, in a real session of each harness, what the documentation says:

- a `PermissionRequest` hook runs for a request the user is then shown;
- the event's tool input is enough to tell one command from another;
- whether a request can be paired with the later capture of the same tool call.

## Documentation impact

None. Nothing a reader sees changes.

## Risks

- **The findings describe one person's captures.** Another user may repeat instructions often.
  Mitigation: the method is written out above, so the measure can be made again on other
  captures.
- **Hook documentation can be ahead of or behind a harness.** Mitigation: the confirmations
  under Validation come before any design.

## Open questions

- **Is recording permission requests worth a capture change?** It adds a hook event in two
  harnesses, and nobody has measured how often the owner is prompted, because nothing records
  it. Options: record the requests first and look at the counts before designing an action
  (recommended); design the capture and the action together; or archive this plan.

## Decision Log

- 2026-12-06: Drafted at the owner's request, after they named two aims beyond token use: the
  agent needing them less, and differences in behavior across harnesses.
- 2026-12-07: The owner accepted four recommendations: a separate sub-list for interruption
  actions; building the repeated-instruction action first; leaving permission-prompt capture
  unchecked; and, for the harness-difference candidate in [[j5rvawzh]]'s Later actions table,
  treating two sessions as comparable when they are in the same repo.
- 2026-12-07: One row covers all subjects of a kind, by the owner's decision. A row per
  instruction needed a new marker field, a new row identity and a change to how verdicts are
  computed.
- 2026-12-07: The repeated-instruction action is dropped. The recommendation to build it first
  rested on the data being captured, not on the pattern being present, and the measure above
  shows it is nearly absent.
- 2026-12-07: Parked by the owner's decision, with the permission-prompt check recorded. The
  title changed from "Add Actions for How Often the Agent Needs You and Where Harnesses
  Differ": this plan builds no action yet and no longer touches harness differences, which stay
  in [[j5rvawzh]]'s Later actions table.
