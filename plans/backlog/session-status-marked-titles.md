---
id: x6hkisto
next_action: Review the design and its one open question, then run /plan-promote on this plan to prepare it for implementation
blocked_by: []
depends_on: []
related: ["gcfw77cq", "96r9wbj0"]
reviewed_commit: aa27cdf4ef509509b0bbf35363b95355239feb08
worktree:
---
# Session Titles Show Whether a Plan Step Is Ready or Blocked

## Summary

When a plan command finishes, put its outcome mark at the front of the session's title: ✅ when the
plan can move to the next stage, 🟡 when it waits on the user's decision, ⛔ when it is blocked. A
person running many sessions can then see from the sidebar which ones are ready and which need
attention, without opening each one. When CodeRabbit, an automated pull request reviewer, accepted
a review of the plan's pull request at its latest commit, a rabbit (🐇) follows the outcome mark:
`✅ 🐇 /plan-execute: <plan title>`. The agent renames its own session right after the completion
report, from a title the `roborepo` CLI computes. A title the user wrote is never changed, and the
user is never asked to approve a rename.

## Context

"Session Titles Show the Workflow Stage" (`gcfw77cq`, completed) gave plan sessions titles such as
`/plan-execute: Stage Titles for Codex Sessions`. This plan builds on these pieces of that work:

| Piece | Where | What it does today |
| --- | --- | --- |
| Title hook | `globals/packages/plan-suite/hooks-claude.json` runs `roborepo plans session-title --harness claude` (`scripts/cli/plans-session-title.mjs`) | On each prompt, sets the stage title. Replaces the current title only when it starts with a stage prefix; any other title counts as one the user wrote and is left alone |
| Title text rules | `modules/plan-suite/session-title.mjs` | Formats titles (`sessionTitle`), recognizes stage prefixes (`hasStagePrefix`), caps length at 59 characters |
| Report command | `roborepo plans report` (`modules/plan-suite/report-lines.mjs`) | Every plan command runs it before its completion report. It returns the `statusLine`, which starts with ✅, 🟡, or ⛔ (`MARKS`) |
| `session-title` capability | `globals/harnesses/claude/provider.json`, `scripts/harnesses/contract.mjs`, `scripts/harnesses/claude/session-title.mjs` | Declares that Claude can set a title from a hook, and holds the Claude-specific hook input and output shapes |

The title is set only when a prompt is submitted, so it never reflects how a run ended.

### What can rename a session mid-run

Claude Code runs in two places that matter here: the Claude desktop app, which gives the agent
session-management tools, and a terminal, which does not. The desktop app's tools include one that
reads a session's details, its title among them (`get_session`), and one that renames a session
(`set_session_title`); both accept `self` for the agent's own session.

| Route | Renames at report time? |
| --- | --- |
| Stop hook (end of turn) | No. Claude Code's hooks reference (code.claude.com/docs/en/hooks, read 2026-12-14) lists `sessionTitle` output only for `UserPromptSubmit` and `SessionStart`. The Stop hook can read the final message but cannot set a title |
| `UserPromptSubmit` hook | Only when the next prompt arrives, which is too late |
| The agent, with `set_session_title` | Yes, in the desktop app. Claude Code in a terminal and Codex have no such tool |

The desktop app asks the user to approve a rename when the user set the current title. This plan
avoids that prompt by never renaming such a title.

### How CodeRabbit reviews are requested today

`/plan-execute` (at its handoff) and `/plan-review` run `roborepo delivery request-review`
(`modules/delivery/review-requests.mjs`). It posts `@coderabbitai review` on the pull request once
per head commit and reports how CodeRabbit answered. The CodeRabbit reviewer provider
(`modules/delivery/reviewers/coderabbit.mjs`) reads only the pull request's comments and decides:

| Function | Result | Meaning |
| --- | --- | --- |
| `assess` | `absent` | CodeRabbit never posted its summary comment: it is not installed on this repo |
| `classifyReply` | `started` | CodeRabbit answered the request with "Action performed": a review is running or ran |
| `classifyReply` | `rate-limited` | CodeRabbit answered "Review rate limited": no review runs |
| `classifyReply` | `refused` or `pending` | Any other answer, or none yet: no review is confirmed |

Only `started` means a CodeRabbit review is actually running or has run for the current code.

## Goals

- After a plan command's completion report, the session title starts with that report's mark, in
  the Claude desktop app.
- A title the user wrote (one with no stage prefix) is never renamed and never triggers an approval
  prompt.
- When the next plan command starts in the same session, the title hook replaces the marked title
  with the new stage title, without a mark: a stage in progress has no outcome yet.
- A 🐇 follows the outcome mark only when CodeRabbit accepted a review request for the pull
  request's current head commit. A repo without CodeRabbit, a rate-limited or refused request, and
  a plan with no pull request get no rabbit.
- Harness-specific knowledge stays in the harness provider, and reviewer-specific knowledge in the
  reviewer provider (see Proposed design).

## Non-goals

- Marks in Codex or in Claude Code run in a terminal. Neither lets the agent rename its session; the
  Codex work stays in "Stage Titles for Codex Sessions" (`96r9wbj0`).
- Marking `Quick Change:` or `/plan sub-task:` sessions. They have no report command or mark.

## Proposed design

```mermaid
sequenceDiagram
    participant Agent as Agent (plan command)
    participant CLI as roborepo plans report
    participant Provider as Claude provider
    participant App as Desktop app
    Agent->>App: read own title (get_session self)
    Agent->>CLI: report --harness claude --current-title "<title>" --json
    CLI->>Provider: declares session-title-rename?
    CLI->>CLI: plan's pull request: reviewer accepted a request for its head? (🐇)
    CLI-->>Agent: statusLine, nextSteps, record, sessionTitle
    alt sessionTitle is a string
        Agent->>App: set_session_title(self, sessionTitle)
    else sessionTitle is null
        Agent->>Agent: leave the title alone
    end
```

Title examples, with `X` standing for the plan title `Stage Titles for Codex Sessions`:

| Current title | Report mark | CodeRabbit | `sessionTitle` returned | Why |
| --- | --- | --- | --- | --- |
| `/plan-execute: X` | ⛔ | none | `⛔ /plan-execute: X` | Stage title gains the mark |
| `✅ /plan-execute: X` | ⛔ | none | `⛔ /plan-execute: X` | An earlier mark is replaced, never stacked |
| `/plan-execute: X` | ✅ | review started | `✅ 🐇 /plan-execute: X` | Reviewer badge after the outcome mark |
| `✅ 🐇 /plan-execute: X` | ✅ | rate-limited at a new commit | `✅ /plan-execute: X` | Badges are recomputed each time, never carried over |
| `My retry work` | any | any | `null` | The user wrote it |
| none, or app-generated | any | any | `null` | Not a stage title; the title hook owns giving it one |

### Shared title text (`modules/plan-suite/session-title.mjs`)

This module is pure and imports only the lifecycle manifest, which keeps the title hook cheap on
every prompt. It stays that way.

- A stage title may start with emoji badges, each followed by a space: the status mark, then any
  reviewer badges. The private prefix parser behind `hasStagePrefix` and `titleFromPrompt` skips
  any leading emoji tokens, so it needs no list of reviewer badges and a new reviewer needs no
  change here. The title hook then still replaces a marked title at the next stage instead of
  treating it as the user's. A `Session title:` line in a prompt that carries badges yields the
  title without them, since a new stage has no outcome.
- A new exported function in this module takes a current title, a mark, and a list of badges. It
  returns the title with any old badges removed and the new ones in front, or null when the
  current title has no stage prefix. It lives here because it reuses the private `fitTitle`
  helper, which cuts a description at a word boundary to the 59-character cap; the badges and
  their spaces count toward that cap.
- The marks move here as an exported constant, and `report-lines.mjs` imports them in place of its
  private `MARKS`. Importing the other way would form a cycle (`report-lines.mjs` imports
  `index.mjs`, which imports `session-title.mjs`) and pull Git and review code into the hook.

### Harness provider

- A new capability, `session-title-rename`, means "the agent can rename its own session during a
  run." The Claude provider manifest (`globals/harnesses/claude/provider.json`) declares it; no
  other provider does. `scripts/harnesses/contract.mjs` lists it as a capability with no adapter
  methods, since the agent performs the rename with its own tool.
- `roborepo plans report` gains `--harness <id>` and `--current-title <title>`. It returns a
  `sessionTitle` field only when the named provider declares `session-title-rename`; otherwise the
  field is null. Without `--harness`, it behaves as today.

### Reviewer badge

The head commit is the newest commit on the pull request's branch. The forge provider is
RoboRepo's code for one Git host (`modules/forge/providers/github/`); delivery code reaches the
pull request only through it.

- The CodeRabbit reviewer provider gains `badge: "🐇"` and a pure function that is true only when
  `assess` finds a request newer than the head commit and `classifyReply` for that request returns
  `started`. It does not use `assess`'s `requested` state, which also covers a request still
  waiting for a reply. `absent`, `rate-limited`, `refused`, and `pending` all mean false.
- The delivery module (`modules/delivery/review-requests.mjs`) gains a read-only function that
  takes a checkout path and returns the badges of every reviewer provider whose review is active on
  that checkout's pull request. It finds the pull request with `currentPullRequest`, reads the
  conversation once through the forge provider, as `requestReviews` does, and posts nothing.
  `modules/plan-suite/sync-base.mjs` already imports delivery code, and delivery imports nothing
  from the plan suite, so this adds no import cycle.
- `roborepo plans report` already finds the plan's linked worktree (`linkedWorktreeNamed` in
  `report-lines.mjs`). When it is computing a `sessionTitle` and that worktree exists, it passes the
  worktree's path, never the directory the report runs in, which is usually the primary checkout.
  `currentPullRequest` refuses unless exactly one open pull request has the pushed head, so a plan
  with no worktree, no open pull request, or a merged one (as at `/plan-close`) gets no badges. A
  refusal or an unreachable host gives no badges and never fails the report.

### Agent instructions

- `globals/packages/plan-suite/skills/plan-write/references/completion-report.md`, which every
  plan command reads before reporting: when the agent has a tool that renames its own session, it
  reads its current title, passes `--harness` and `--current-title` to the report command along
  with the `--json` it already passes (only JSON output carries `sessionTitle`), and sets
  a non-null `sessionTitle` with that tool. A null field means do nothing.
- `globals/packages/plan-suite/rules.md`, "Session Titles Name the Stage": state that a leading
  status mark is part of a stage title, and that a title the user wrote is never renamed.

## Implementation plan

- [ ] Add a failing case to `scripts/test/plan-session-title-check.mjs`: the hook replaces
      `⛔ /plan-execute: X` with the new stage title, and still leaves `My retry work` alone.
- [ ] Make `hasStagePrefix` accept a leading status mark; add the marked-title function and its
      cases from the table above, including the 59-character cut.
- [ ] Add the `session-title-rename` capability to the contract, the manifest schema
      (`scripts/harnesses/provider-manifest.schema.json`), and the Claude provider manifest;
      update `scripts/test/harness-manifest-check.mjs` and its fixture if they enumerate
      capabilities.
- [ ] Add the CodeRabbit badge and its review-active check, with cases for `started`,
      `rate-limited`, `refused`, no reply, a request older than the head commit, and `absent`;
      add the read-only badge function to the delivery module with a fake forge host.
- [ ] Add `--harness` and `--current-title` to `roborepo plans report`, returning `sessionTitle`
      with the badges of the plan's open pull request, read from the plan's worktree even when
      the report runs in the primary checkout (a test covers that case);
      cover declared, undeclared, hand-written, and absent titles in
      `scripts/test/plan-suite-report-check.mjs`. Update the command's usage line.
- [ ] Update `completion-report.md` and the rule text in `rules.md`, then regenerate outputs with
      the repo's generate step.
- [ ] Try it in the desktop app: run `/plan-write` on a scratch plan and confirm the title gains ✅
      with no approval prompt. Only the user can see whether the app shows that prompt, so record
      it under `## Not tested` if an agent runs the rest.

## Validation

- `node scripts/test/plan-session-title-check.mjs` and
  `node scripts/test/plan-suite-report-check.mjs` pass, including the new cases.
- `node scripts/test/harness-manifest-check.mjs` passes with the new capability.
- In the Claude desktop app, a finished plan command leaves its session titled with the report's
  mark, and a session the user renamed keeps its name, with no approval prompt in either case.
- A `/plan-execute` run whose handoff got "review started" from CodeRabbit ends with
  `✅ 🐇 /plan-execute: …`; in a repo without CodeRabbit the same run ends with no rabbit.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Session titles section: the outcome mark and what each mark means |
| `docs/user/guides/harnesses/supported-harnesses.md` | Note the new capability and that only the Claude desktop app marks titles |
| `docs/internal/harness-provider-interface.md` | Add `session-title-rename` to the capability table |
| `docs/user/reference/plans-portal.md` | Check whether its title description needs the mark; update if so |

## Risks

- The desktop app's own rule for "the user set this title" might count a hook-set title as
  user-set. Then every rename would prompt. The desktop trial in the implementation plan catches
  this; if it happens, the plan returns to the user before shipping.
- The rabbit is decided only from replies to `@coderabbitai review` requests. A review CodeRabbit
  starts on its own when a commit is pushed, with no request, is not seen. Plan sessions always
  request one through `roborepo delivery request-review`, so this misses only reviews outside that
  flow. Whether CodeRabbit answers a request for an already-reviewed commit with "Action performed"
  is not checked; if it answers otherwise, that commit gets no rabbit.
- `assess` counts only requests posted by the identity running `roborepo` (RoboRepo's GitHub bot
  account). A request the user posts by hand from their own account gives no rabbit.
- An agent that skips the instruction leaves the title unmarked. That is the current behavior, so
  nothing gets worse.

## Decision Log

- Never rename a title the user wrote, rather than letting the desktop app ask to approve the
  rename. Decided by the user: a renamed session is theirs to leave alone.
- Whether a harness can rename mid-run is a provider capability, not an agent-only judgment.
  Decided by the user. The simpler alternative, an instruction to rename "if you have a tool that
  renames your own session" with no capability, drops the per-harness record of who supports it.
- The rabbit shows only for a review CodeRabbit accepted on the current head commit, not for a
  request that was rate-limited or refused. Decided by the user: the badge means a review is really
  running or ran.
- The 🐇 belongs to the CodeRabbit reviewer provider, and the title parser skips any leading emoji
  rather than a fixed list, so adding a reviewer needs no change to title code. A parser that
  skips only the three marks and 🐇 is as small, but ties title code to one reviewer.

## Open questions

- Should a plan command that marks its title also mark it ⛔ when it stops early without running the
  report command, such as a crash or a refused start? Recommendation: no. Only the report command
  decides the mark, which keeps the title and the report in agreement.

