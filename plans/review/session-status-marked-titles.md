---
id: x6hkisto
next_action: Merged to main and every check is settled; run /plan-close on this plan once CI on the merged commit is green.
blocked_by: []
depends_on: []
related: ["gcfw77cq", "96r9wbj0", "cl5aiypu"]
reviewed_commit: aa27cdf4ef509509b0bbf35363b95355239feb08
worktree: session-status-marked-titles
case_study: skip
---
# Session Titles Show Whether a Plan Step Is Ready or Blocked

## Summary

When a plan command finishes, put its outcome mark at the front of the session's title: ✅ when the
plan can move to the next stage, 🟡 when it waits on the user's decision, ⛔ when it is blocked. A
person running many sessions can then see from the sidebar which ones are ready and which need
attention, without opening each one. When CodeRabbit, an automated pull request reviewer, reviewed
the plan's pull request at its latest commit, a rabbit (🐇) follows the outcome mark:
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
| Report command | `roborepo plans report` (`modules/plan-suite/report-lines.mjs`, wired in `scripts/cli/plans-command.mjs`) | Every plan command runs it before its completion report. It returns the `statusLine`, which starts with ✅, 🟡, or ⛔ (the private `MARKS` constant) |
| `session-title` capability | `scripts/harnesses/contract.mjs`, `globals/harnesses/claude/provider.json`, `scripts/harnesses/claude/session-title.mjs` | Declares that a harness can set a title from a hook, and holds its hook input and output shapes. Claude and OpenCode declare it; Codex does not |

The title is set only when a prompt is submitted, so it never reflects how a run ended.

### What can rename a session mid-run

Claude Code runs in two places that matter here: the Claude desktop app, which gives the agent
session-management tools, and a terminal, which does not. The desktop app's tools include one that
reads a session's details, its title among them (`get_session`), and one that renames a session
(`set_session_title`); both accept `self` for the agent's own session. Both use the same RoboRepo
provider (`claude`), so the provider cannot tell them apart.

| Route | Renames at report time? |
| --- | --- |
| Stop hook (end of turn) | No. Claude Code's hooks reference (code.claude.com/docs/en/hooks, read 2026-12-14) lists `sessionTitle` output only for `UserPromptSubmit` and `SessionStart`. The Stop hook can read the final message but cannot set a title |
| `UserPromptSubmit` hook | Only when the next prompt arrives, which is too late |
| The agent, with `set_session_title` | Yes, in the desktop app. Claude Code in a terminal and Codex have no such tool |

The desktop app asks the user to approve a rename when the user set the current title. This plan
avoids that prompt by never renaming such a title.

### How CodeRabbit reviews are requested today

`/plan-execute` (at its handoff) and `/plan-review` run `roborepo delivery request-review`
(`requestReviews` in `modules/delivery/review-requests.mjs`, from "Pull requests ask their
automated reviewer for a review without a person typing it", `cl5aiypu`, completed). It posts
`@coderabbitai review` on the pull request once per head commit and reports how CodeRabbit
answered. The CodeRabbit reviewer provider (`modules/delivery/reviewers/coderabbit.mjs`) reads only
the pull request's comments. Its `assess` returns one of four states:

| `assess` state | Meaning |
| --- | --- |
| `absent` | CodeRabbit never posted its summary comment: it is not installed on this repo |
| `needed` | The current identity has not asked since the head commit |
| `requested` | The newest such request started a review, or is still inside its 60-second reply wait |
| `retry` | The newest such request was rate-limited, refused, or got no reply in time |

`classifyReply`, exposed on the same provider object, reads the reply to one request: `started`
("Action performed"), `rate-limited`, `refused`, or `pending` (no reply yet). Before this plan, only `started` meant a
CodeRabbit review is actually running or has run for the current code; see the Decision Log for the rule the 🐇 uses.

## Goals

- After a plan command's completion report, the session title starts with that report's mark, in
  the Claude desktop app.
- A title the user wrote (one with no stage prefix) is never renamed and never triggers an approval
  prompt.
- When the next plan command starts in the same session, the title hook replaces the marked title
  with the new stage title, without a mark: a stage in progress has no outcome yet.
- A 🐇 follows the outcome mark only when CodeRabbit submitted a review on the pull request's
  current head commit, or accepted a review request there. A repo without CodeRabbit, a
  rate-limited or refused request, a review of an older commit, and a plan with no pull request get
  no rabbit.
- Harness-specific knowledge stays in the harness provider, and reviewer-specific knowledge in the
  reviewer provider (see Proposed design).

## Non-goals

- Marks in Codex or in Claude Code run in a terminal. Neither lets the agent rename its session; the
  Codex work stays in "Stage Titles for Codex Sessions" (`96r9wbj0`).
- Marking `Quick Change:` or `/plan sub-task:` sessions. They have no report command or mark.
- Marking a run that stops before the report command, such as a crash or a refused start (see
  Decision Log).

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
    CLI->>CLI: plan's pull request: reviewer reviewed its head? (🐇)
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
  reviewer badges. The private prefix parser behind `hasStagePrefix` and `titleFromPrompt`
  (`stagePrefixOf`) skips any leading emoji tokens, so it needs no list of reviewer badges and a
  new reviewer needs no change here. The title hook then still replaces a marked title at the next
  stage instead of treating it as the user's. A `Session title:` line in a prompt that carries
  badges yields the title without them, since a new stage has no outcome.
- A new exported function in this module takes a current title, a mark, and a list of badges. It
  returns the title with any old badges removed and the new ones in front, or null when the
  current title has no stage prefix. It lives here because it reuses the private `fitTitle`
  helper, which cuts a description at a word boundary to the 59-character cap; the badges and
  their spaces count toward that cap. The cap is measured with JavaScript string length, as
  `fitTitle` does today, so 🟡 and 🐇 (two UTF-16 units each) count as two. That over-counts
  rather than under-counts against the desktop app's limit.
- The marks move here as an exported constant, and `report-lines.mjs` imports them in place of its
  private `MARKS`. Importing the other way would form a cycle (`report-lines.mjs` imports
  `index.mjs`, which imports `session-title.mjs`) and pull Git and review code into the hook.

### Harness provider

- A new capability, `session-title-rename`, means "the agent can rename its own session during a
  run." Only the Claude provider manifest (`globals/harnesses/claude/provider.json`) declares it.
- `scripts/harnesses/contract.mjs` adds it to `HARNESS_CAPABILITIES` and to
  `CAPABILITY_REQUIRED_METHODS`, which must have an entry for every capability (the manifest check
  asserts it, and `validateCapabilityAdapters` fails a declared capability without one). The entry
  is `{ group: "sessionTitle", methods: [] }`: the agent performs the rename with its own tool, so
  no adapter method is needed, and requiring the `sessionTitle` group means only a harness that can
  already set a title from a hook can declare it. The provider manifest schema
  (`scripts/harnesses/provider-manifest.schema.json`) lists it in its capability enum.
- The capability is a per-provider upper bound, not proof that a tool exists: Claude in a terminal
  shares the Claude provider but has no rename tool. The agent's own tool list is the last gate; an
  agent without `get_session` cannot read its title and passes no `--current-title`, so it gets
  null.
- `roborepo plans report` gains `--harness <id>` and `--current-title <title>`. It returns a
  `sessionTitle` field only when the named provider declares `session-title-rename` and the current
  title has a stage prefix; otherwise the field is null. Without `--harness`, it behaves as today.

### Reviewer badge

The head commit is the newest commit on the pull request's branch. The forge provider is
RoboRepo's code for one Git host (`modules/forge/providers/github/`); delivery code reaches the
pull request only through it.

- The CodeRabbit reviewer provider gains `badge: "🐇"` and a pure function that is true when
  CodeRabbit submitted a review on the head commit, or when `assess` finds a request newer than the
  head commit and `classifyReply` for that request returns `started`. It does not use `assess`'s
  `requested` state, which also covers a request still waiting for a reply. `absent`, `needed`,
  `rate-limited`, `refused`, and `pending` with no review on the head commit all mean false. The
  GitHub provider's conversation read returns reviews with the commit each was submitted on.
- The delivery module (`modules/delivery/review-requests.mjs`) gains a read-only function that
  takes a checkout path and returns the badges of every reviewer provider whose review is active on
  that checkout's pull request. It finds the pull request with `currentPullRequest`, reads the
  conversation once through the forge provider, as `requestReviews` does, and posts nothing.
  `review-requests.mjs` and what it imports (`operations.mjs`, the forge registry, repository Git
  helpers, the reviewer providers) import nothing from the plan suite, and
  `modules/plan-suite/sync-base.mjs` already imports `modules/delivery/operations.mjs`, so this adds
  no import cycle. (Another delivery file, `merged-change.mjs`, does import the plan suite; the
  report must not import it.)
- `roborepo plans report` already finds the plan's linked worktree (`linkedWorktreeNamed` in
  `report-lines.mjs`). When it is computing a `sessionTitle` and that worktree exists, it passes the
  worktree's path, never the directory the report runs in, which is usually the primary checkout.
  `currentPullRequest` refuses unless exactly one open pull request has the pushed head, so a plan
  with no worktree, no open pull request, or a merged one (as at `/plan-close`) gets no badges. A
  refusal or an unreachable host gives no badges and never fails the report. The badge lookup runs
  only when `sessionTitle` is being computed, so reports without `--harness` make no extra host
  calls.

### Agent instructions

- `globals/packages/plan-suite/skills/plan-write/references/completion-report.md`, which every
  plan command reads before reporting: when the agent has a tool that renames its own session, it
  reads its current title, passes `--harness` and `--current-title` to the report command along
  with the `--json` it already passes (only JSON output carries `sessionTitle`), and sets
  a non-null `sessionTitle` with that tool. A null field means do nothing.
- `globals/packages/plan-suite/rules.md`, "Session Titles Name the Stage": state that a leading
  status mark is part of a stage title, and that a title the user wrote is never renamed.

## Implementation plan

- [x] Add failing cases to `scripts/test/plan-session-title-check.mjs`: the hook replaces
      `⛔ /plan-execute: X` and `✅ 🐇 /plan-execute: X` with the new stage title, still leaves
      `My retry work` alone, and a `Session title:` line carrying badges yields the title without
      them.
- [x] Make the prefix parser skip leading emoji tokens; export the marks and add the marked-title
      function with the cases from the title table above, including the 59-character cut with
      two-unit emoji. Switch `report-lines.mjs` to the exported marks.
- [x] Add the `session-title-rename` capability to `HARNESS_CAPABILITIES`,
      `CAPABILITY_REQUIRED_METHODS` (`sessionTitle` group, no methods), the manifest schema enum,
      and the Claude provider manifest. In `scripts/test/harness-manifest-check.mjs`, assert that
      Claude declares it and Codex and OpenCode do not.
- [x] Add the CodeRabbit `badge` and its review-active check, with cases for `started`,
      `rate-limited`, `refused`, no reply, a request older than the head commit, and `absent`;
      add the read-only badge function to the delivery module, tested with a fake forge host,
      including a refusal from `currentPullRequest` returning no badges.
- [x] Add `--harness` and `--current-title` to `roborepo plans report`, returning `sessionTitle`
      with the badges of the plan's open pull request, read from the plan's worktree even when
      the report runs in the primary checkout (a test covers that case). Cover a declaring
      harness, a non-declaring harness, a hand-written title, an absent title, and no `--harness`
      (output unchanged) in `scripts/test/plan-suite-report-check.mjs`. Update the command's usage
      line in `scripts/cli/plans-command.mjs`.
- [x] Update `completion-report.md` and the rule text in `rules.md`, regenerate the tracked outputs
      built from rule fragments, and update the docs under Documentation impact.

## Validation

- `node scripts/test/plan-session-title-check.mjs` and
  `node scripts/test/plan-suite-report-check.mjs` pass, including the new cases.
- `node scripts/test/harness-manifest-check.mjs` passes with the new capability.
- The delivery and CodeRabbit provider tests that cover `requestReviews` pass with the new badge
  cases.
- On this plan's own pull request, after CodeRabbit reviews the head commit or accepts a request there, the
  worktree's `plans report --harness claude --current-title "/plan-execute: <title>" --json`
  returns `sessionTitle` starting `✅ 🐇 ` (or the run's mark); with `--harness codex` it returns
  null.

## Not tested

- [x] Live 🐇 on this plan's own pull request (kirinmurphy/roborepo-alpha#168), once CodeRabbit has
      submitted a review on its head commit. Expected: `sessionTitle` starts with the run's mark
      followed by `🐇 `, and is `null` for Codex. — Verified by agent 2026-12-15 at 72f4838c:
      `./bin/roborepo plans report x6hkisto --command plan-execute --harness claude
      --current-title="/plan-execute: Session Titles Show Whether a Plan Step Is…" --json` →
      `✅ 🐇 /plan-execute: Session Titles Show Whether a Plan…`; with `--harness codex` → `null`.

## Post-merge checks

- [x] In the Claude desktop app, run `/plan-write` on a scratch plan, then confirm the session title
      gains ✅ with no approval prompt; rename a second session by hand, run a plan command in it,
      and confirm its title is unchanged and no prompt appears. Expected: marked title, user title
      untouched, no prompt in either. Needs the merge: the `roborepo` CLI runs from the primary
      checkout and the completion-report instructions install through `roborepo update` from the
      merged base. Only the user can see whether the app shows an approval prompt.
      Run in one `/plan-close` session at bc83a225, in place of a scratch `/plan-write` and a second
      session. The session gained ⛔ on its stage title. The user then renamed it by hand to "this is a
      rename"; `roborepo plans report` returned a null `sessionTitle` for that title, and the title hook,
      given it with a `/plan-close` prompt, printed nothing. — Confirmed by the user 2026-12-17: no
      prompt when the title gained ⛔, and the hand-written title stayed unchanged with no prompt.

## Completion summary

Completed 2026-12-17. In the Claude desktop app, a plan command's report now puts its outcome mark on
the session title, followed by 🐇 when CodeRabbit reviewed, or accepted a review request at, the pull
request's head commit. Titles the user wrote are left alone. Landed through
kirinmurphy/roborepo-alpha#168.

## Verification

- Absorbing commit: bc83a225c5fcd4a102a814ce6a4ca337cd36eda8
- Approved commit: ee362bfba4e3ed6b30a2470849d065781fda8bef, approval fresh at close; the absorbing
  commit has the same tree.
- CI: green at bc83a225c5fcd4a102a814ce6a4ca337cd36eda8 (check macos-latest, check ubuntu-latest,
  windows-installer).
- Passed locally at bc83a225: plan-session-title-check, plan-suite-report-check,
  harness-manifest-check, coderabbit-reviewer-check, delivery-operations-check, and
  forge-provider-contract-check.
- Docs checked against the landed code: the four under Documentation impact, and
  docs/internal/cli-internals.md. No drift found.
- The landed change was reviewed against the requirements, with no blocking or actionable findings.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | Session Titles section: the outcome mark, what each mark means, the 🐇 badge, and that only the Claude desktop app marks titles |
| `docs/user/guides/harnesses/supported-harnesses.md` | Note the new capability and that only the Claude desktop app marks titles |
| `docs/internal/harness-provider-interface.md` | Add `session-title-rename` to the capability table (no adapter methods; requires the `sessionTitle` group) |
| `docs/user/reference/plans-portal.md` | The `roborepo plans report` row: the `--harness` and `--current-title` flags and the `sessionTitle` field |

## Risks

- The desktop app's own rule for "the user set this title" might count a hook-set title as
  user-set. Then every rename would prompt. The post-merge desktop check catches this; if it
  happens, the plan goes back to the user before it closes.
- A review CodeRabbit is still running shows no rabbit unless it accepted a request: a review
  counts only once CodeRabbit submits it. On this plan's own pull request, CodeRabbit reviewed
  each commit without answering any request, so between a push and its review the title has no
  rabbit.
- `assess` counts only requests posted by the identity running `roborepo` (RoboRepo's GitHub bot
  account). A request the user posts by hand from their own account gives no rabbit.
- The badge lookup adds a host read to reports that compute a title. It fails open (no badge) and
  is skipped without `--harness`, so reports in a terminal or Codex cost nothing extra.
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
- A run that stops before the report command (a crash, a refused start) leaves its title unmarked
  rather than marking it ⛔. Only the report command decides the mark, which keeps the title and
  the report in agreement. Settled at promotion on the plan's own recommendation; easy to revisit.
- The new capability's contract entry is `{ group: "sessionTitle", methods: [] }`. The contract
  requires an entry for every capability, and tying it to the `sessionTitle` group keeps a harness
  that cannot set any title from declaring it. Settled at promotion.
- An unknown `--harness` id, and `--current-title` without `--harness`, are usage errors (exit 2)
  rather than a null `sessionTitle`. Silently returning null would hide a typo in the agent's
  instructions; every other bad report flag is already a usage error. An empty `--current-title`
  is accepted and gives null, because a session with no title has nothing to pass.
- `reportLines` takes the badge reader as an injectable `reviewBadges` parameter (default: the
  delivery module's `reviewBadges`). The alternative, driving the CLI against a fake `gh`, would
  need a GitHub-shaped pushed pull request in the plan-store fixture; injection tests the one fact
  that matters here, that badges are read from the plan's worktree, with no host.
- `globals/packages/plan-suite/rules.md` is a package fragment rendered into live homes only, not
  into a tracked `generated/` baseline, so the rule change needed no regenerated output.
- The 🐇 also shows when CodeRabbit submitted a review on the pull request's head commit, not only
  when it answered a `@coderabbitai review` request with "Action performed" (option C). Decided by
  the user. On this plan's own pull request CodeRabbit reviewed each commit but never answered a
  request, so the request-only rule showed no rabbit for a review that really ran. Counting a
  review on the head commit keeps the rule's meaning (a review ran on the current code) and still
  shows nothing for a rate-limited or refused request. Needs the GitHub provider's conversation read
  to return reviews with their commit. A review still running shows no rabbit until it is
  submitted.

## Review

### Findings
- [x] The title badge pattern held invisible characters (a variation selector and a joiner) — fixed in review (53696995)
- [x] The Not tested entry named the wrong reviewed commits, a rate limit that was no longer there, and a command that fails inside the sandbox — fixed in review (plan text)

### Verification
- Validation: clean on pass 1 at 27677546 (fresh-context subagent). Two notes, no blocking or
  actionable findings.
- After the loop, two small fixes landed without a further Validator pass, each with a test:
  780d5946 (`--current-title` followed by another option is a usage error, from a Validator note
  and a CodeRabbit comment) and 19014994 (a title cut never splits an emoji's surrogate pair, from a
  CodeRabbit comment). `/plan-review`'s Validator covers them.
- CI: green at 780d5946 (check macos-latest, check ubuntu-latest, windows-installer).
- After the user's 🐇 decision (option C), the loop restarted: pass 1 at 9443122c found the plan's
  requirement text still stating the request-only rule (fixed in the plan); pass 2 at a7a3a93e found
  this plan's `next_action` stale (fixed in the plan); pass 3 at a7a3a93e was clean. All fresh-context
  subagents.
- CI: green at a7a3a93e (check macos-latest, check ubuntu-latest, windows-installer).
- `/plan-review` Validator (fresh-context subagents): pass 1 at a7a3a93e found only the outdated Not
  tested entry; pass 2 at 72f4838c was clean, covering the review's two fix commits (53696995, 72f4838c).
- Plan and affected tests passed locally at 72f4838c: plan-session-title-check,
  plan-suite-report-check, delivery-operations-check, coderabbit-reviewer-check,
  forge-provider-contract-check, harness-manifest-check, and the prose checks.
- CI: green at 72f4838c3d891ffb82fe123dd5b0989b8626d7da (check macos-latest, check ubuntu-latest,
  windows-installer).
- `/plan-review` Validator pass 3 at 7d4d4334 was clean (fresh-context subagent), covering the fix for a
  repeated `--current-title`; plan-suite-report-check, plan-session-title-check, plan-suite-check,
  and the prose checks passed locally with it.
- CI: green at 7d4d4334a90d54d435b06c2ec4550f13dc9267d2 (check macos-latest, check ubuntu-latest,
  windows-installer).
- Base sync: main at 91609259 merged cleanly into the branch as
  ee362bfba4e3ed6b30a2470849d065781fda8bef; the plan's tests and the delivery, forge, harness
  manifest, and prose checks passed there.
- `/plan-review` Validator pass on the merge at ee362bfb was clean (fresh-context subagent), covering
  docs/internal/cli-internals.md, the one file both sides changed.
- CI: green at ee362bfba4e3ed6b30a2470849d065781fda8bef (check macos-latest, check ubuntu-latest,
  windows-installer).
- Approval answer, given by the user in the review session on 2026-12-17: "Approve ee362bfb".

### Result
- Status: complete
- Reviewed implementation commit: ee362bfba4e3ed6b30a2470849d065781fda8bef
- Base commit: 91609259b810b6d03ac23d5acd3923aa0930af73

### Approval
- Decision: approved
- Reviewed implementation commit: ee362bfba4e3ed6b30a2470849d065781fda8bef
- Confirmed by: human
