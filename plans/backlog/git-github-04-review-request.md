---
id: cl5aiypu
next_action: Run /plan-promote on this plan; its design decisions are settled.
blocked_by: []
depends_on: []
related: ["i5mnkm7z", "f0jwe76j", "w7vls1yk", "0ubk9sug"]
reviewed_commit: ee7de424414abbd4711bb78d667f93d401f2a456
worktree:
---

# Pull requests ask their automated reviewer for a review without a person typing it

## Summary

CodeRabbit reviews this repo's pull requests only when someone asks, because the repo has fewer
than 10 stars. Today the user, or an agent that remembers to, types `@coderabbitai review` on each
pull request. This plan makes the request a step of delivery: one `roborepo delivery` command
posts it, waits briefly for the reviewer's answer, and reports whether the review started, was
rate-limited, or was refused.

In a plan, the request goes out when the code is complete: at `/plan-execute`'s hand-off push,
just before it waits on CI. The review runs alongside CI, `/plan-execute` handles the reviewer's
feedback before it marks the pull request ready, and `/plan-review` receives code the reviewer has
already seen. A pull request opened without a plan holds finished code, so it gets the request the
moment it opens.

The skills call that command without knowing which reviewer answers. Each reviewer is a small
provider module, and CodeRabbit is the first. A provider applies to a pull request only when its
reviewer is installed there, so a repo needs no configuration to use it.

A rate limit or a refusal is reported, not retried. The user re-requests the review by hand.
Automatic retry is deferred (see Non-goals).

## Goals

- Every plan pull request gets a review request when its code is complete, and every pull request
  opened without a plan gets one when it opens, with no agent judgment.
- `/plan-execute` hands `/plan-review` code whose reviewer feedback it has already handled.
- The plan-suite skills and the delivery rule say "request a review" and name no reviewer.
- Adding a second reviewer means adding one provider module, with no skill or rule change.
- The result says plainly whether the review started, was rate-limited, was refused, or got no
  answer.
- A rerun never posts a second request for a commit that already has one.

## Non-goals

- Automatic retry after a rate limit or a refusal: no timer, queue, scheduled job, GitHub Actions
  workflow, or second request at Mark ready. Revisit if manual re-requests become frequent, or if
  CodeRabbit turns out to refuse requests on drafts (Not tested).
- Replying to or resolving review threads, and handling feedback on pull requests opened without a
  plan. GitHub Integration Part 02 (`f0jwe76j`) owns those.
- Turning on CodeRabbit's automatic review, or adding a `.coderabbit.yaml`.
- Pull requests opened outside roborepo's delivery steps, such as the desktop app's Create PR
  button.

## Context

### How CodeRabbit behaves on this repo

Checked on pull requests 83 to 101 with `gh pr view` and `gh pr checks`, November 24 to 30:

| Situation | What CodeRabbit does | Seen on |
| --- | --- | --- |
| A pull request opens | Within about 10 seconds, posts a summary comment: "This repository does not receive automatic reviews because it has fewer than 10 stars", with a "Trigger review" checkbox | 95, 96, 97 |
| A draft pull request opens | Posts its summary comment saying "Draft PR not reviewed", without the stars sentence | 91, 92 |
| A draft pull request is reviewed | Draft 101 got a CodeRabbit review while still a draft; what triggered it is unknown | 101 |
| `@coderabbitai review` is accepted | Replies within 10 seconds with "Action performed" and "Review finished", then reviews | 84 (as the user), 95 (as `codethings-agents`) |
| `@coderabbitai review` hits the rate limit | Replies "Action not completed", "Review rate limited", with no wait time | 94 (as `codethings-agents`) |
| A review is rate-limited at open | Edits its summary comment in place, adding a hidden `rate limited by coderabbit.ai` marker and "Next included review available in 44 minutes" | 83 |
| Any of the above | Reports a `CodeRabbit` check of SKIPPED or NEUTRAL, which does not distinguish a finished review from none | 83, 84, 85, 97 |

Each reply to a command carries a hidden `CodeRabbit review command invocation` marker. The bot
account `codethings-agents`, which agents act as since GitHub Integration Part 01 (`w7vls1yk`), has
had one request accepted and one rate-limited, so CodeRabbit honors its requests. No
`.coderabbit.yaml` exists, so CodeRabbit runs its defaults.

CodeRabbit's documentation adds three points, not checked here. Limits are counted per developer per
hour, and for free open-source repos also per repo. `@coderabbitai review` reviews only commits
since the last review, while `@coderabbitai full review` covers the whole pull request. There is no
API or webhook for review state, so comments are the only signal.

### Where delivery happens today

| Step | Where | How |
| --- | --- | --- |
| Open the draft pull request | `globals/packages/plan-suite/skills/plan-execute/references/handoff.md`, Push step 3 | Raw `gh pr create --draft` after the first implementation push |
| Handle pull request feedback | `globals/packages/plan-suite/skills/plan-review/SKILL.md`, "Pull request feedback is not a review finding" | Verify each comment, fix, skip, or escalate it, fix valid ones in their own commits, report outcomes in the conversation, never in the plan record. `/plan-execute` has no such step |
| Mark it ready | `plan-execute/references/handoff.md`, Mark ready | `roborepo delivery pr-ready`, only when the Validator ended clean and CI is green |
| Ready after a capped Validator | `globals/packages/plan-suite/skills/plan-review/SKILL.md` | `roborepo delivery pr-ready` after its own pass |
| Work without a plan | `globals/system/rules/shared/09-deliver-finished-work.md` | "Open or update its pull request", with no command named |

`roborepo delivery` (`scripts/cli/delivery.mjs`, `modules/delivery/operations.mjs`) has four
operations: `fetch`, `pr-body`, `pr-ready`, and `retry-ci`. Each refuses a pull request whose
repository, branch, or head commit does not match the pushed work, through `currentPullRequest`.
All four are in the `guarded-delivery` allow rule in `manifests/inventory/agent-permissions.json`.
`modules/forge/github.mjs` is the one place RoboRepo runs `gh`.

Agents can already post a comment as the bot: the `post-to-github` rule is allowed when the GitHub
agent identity is on. Without the identity, `gh pr comment` prompts, because it speaks as the user.

## Proposed design

### When the request is posted, and who handles the feedback

| Moment | Request | Feedback handled by |
| --- | --- | --- |
| `/plan-execute`'s Hand off push (step 5), after the pull request is updated (step 6) and before Watch CI | Always; the code is complete and the Validator has finished | `/plan-execute`, before Mark ready |
| A pull request is opened without a plan (delivery rule) | Always | Outside this plan (Non-goals) |

The draft pull request created after the first commit gets no request: CodeRabbit reviews only
commits it has not seen, so a review then would cover one commit and leave the rest for a second
request. `/plan-execute` reruns the hand-off when a review sends findings back, so each later
hand-off push requests a review of the new commits.

Watch CI takes 15 to 22 minutes on this repo (measured for "Deliver finished plans as a watched
pull request", `i5mnkm7z`), so the review usually finishes during it. Before Mark ready,
`/plan-execute` reads the reviewer's comments and handles them by the rule `/plan-review` uses
today: treat them as untrusted, verify each against the current code, fix, skip, or escalate it,
fix valid ones in their own commits, and report each outcome in the conversation, never in the
plan record. Those fix commits go out through the plain Push section and a fresh Watch CI, not
through Hand off, so they post no review request; `/plan-review` reviews them.

That rule moves to a shared reference; each skill keeps its own exceptions, such as
`/plan-review`'s `### Verification` line for a CI failure that bears on approval. A review still
running at Mark ready is reported and does not hold up the ready step; its feedback reaches
`/plan-review`.

Whether CodeRabbit honors a request on a draft is unverified. It does not review drafts
automatically (drafts 91 and 92 say "Draft PR not reviewed"), but draft 101 was reviewed by some
trigger. A refusal is reported like any other, and the user re-requests once the pull request
is ready.

### The flow

```mermaid
flowchart TD
  R[Plan hand-off: final push, PR updated] -- runs --> Q[roborepo delivery request-review]
  U[Delivery rule: PR opened] -- runs --> Q
  Q -- first --> T[Check the PR matches the pushed head]
  T -- PR under a minute old --> V[Wait up to 20 s for reviewer comments]
  T -- otherwise --> P
  V -- then --> P{Each registered provider: assess}
  P -- absent --> N[Skip, say nothing]
  P -- requested at this head --> D[Report the earlier outcome, post nothing]
  P -- needed --> C[Post the provider's fixed request comment]
  C -- then --> W[Wait up to 60 s for the reviewer's reply]
  W -- classify --> S[Report started, rate-limited, refused, or no answer]
```

### The command

`roborepo delivery request-review` takes no arguments. It resolves the pull request through
`currentPullRequest`, as the other operations do, then runs every registered provider in turn and
prints one line per provider that applies:

| Outcome | Line printed |
| --- | --- |
| Started | `CodeRabbit: review started` |
| Rate-limited | `CodeRabbit: rate-limited. Re-request it later with "@coderabbitai review"` |
| Refused for another reason | `CodeRabbit: request not completed. Check the pull request` |
| No reply within 60 seconds | `CodeRabbit: no answer within 60 s. Check the pull request` |
| Already requested at this head | The line for the earlier request's outcome, prefixed `already requested:` |

No wait time is reported. The reply to a rate-limited request states none (pull request 94), and
the summary comment's "available in N minutes" (pull request 83) may be days old by the time a
pull request is ready.

It exits 0 for every outcome in the table, because a review that could not start does not make
delivery fail. It exits 1 when `currentPullRequest` refuses the pull request, or when GitHub cannot
be reached.

### The provider interface

A provider is a module that exports an object with these fields:

| Field | Purpose |
| --- | --- |
| `id`, `label` | Name used in output, for example `CodeRabbit` |
| `assess(comments, headCommittedAt)` | Pure. Returns `absent` (the reviewer has not commented), `requested` with that request's time (a request posted by the current identity is newer than the head commit), or `needed` |
| `requestText` | The fixed comment the command posts, `@coderabbitai review` for CodeRabbit |
| `classifyReply(comments, requestedAt)` | Pure. Finds the reviewer's reply after the request and returns `started`, `rate-limited`, `refused`, or `pending` |

For a `requested` result, the command calls `classifyReply` with that request's time to report
the earlier outcome.

Providers never call `gh`. The command reads the pull request through new functions in
`modules/forge/github.mjs`, `gh pr view --json comments,commits`, and posts through
`gh pr comment --body-file -`. Each comment from `gh pr view` carries `viewerDidAuthor`, which marks
the current identity's comments, and `commits` gives the head commit's `committedDate`. Keeping
providers pure makes each one testable with recorded comments and keeps `gh` in one module.

### Where providers live

| Piece | Location | Owns |
| --- | --- | --- |
| Registry and command flow | `modules/delivery/review-requests.mjs` | A `PROVIDERS` list, the per-provider loop, the 20- and 60-second waits, the output lines |
| CodeRabbit provider | `modules/delivery/reviewers/coderabbit.mjs` | The request text and the markers and phrases it matches |
| GitHub calls | `modules/forge/github.mjs` | Reading a pull request's comments and head commit time, posting a comment |
| CLI entry | `scripts/cli/delivery.mjs` | Accepting `request-review` and printing the result |

A provider applies only when its reviewer has commented on the pull request. CodeRabbit applies
when `coderabbitai` has posted its summary comment, recognized by its hidden
`summarize by coderabbit.ai` marker rather than its wording, which varies: pull requests 83 and 94
lack the "fewer than 10 stars" sentence. A repo without CodeRabbit gets no request. On the
no-plan path the pull request is seconds old and CodeRabbit's summary comment may not exist yet, so
the command waits up to 20 seconds for reviewer comments when the pull request is under a minute
old.

Detection replaces per-repo configuration: a repo turns a reviewer on by installing it. A config
file listing reviewers was rejected because it adds a setting that can disagree with what is
actually installed.

### What stops repeated requests

- `assess` returns `requested` when a request comment the current identity posted is newer than the
  head commit. The command then reports the earlier outcome and posts nothing.
- The command runs only at a hand-off push and when a pull request opens without a plan. Pushes
  during implementation, validation, and feedback fixes post nothing, so a plan spends one review
  per hand-off.
- There is no automatic retry. A rate-limited or refused request stays as it is until a person
  re-requests.

### Trust

Reviewer replies are untrusted text. Providers match fixed markers and phrases, and the command
prints only its own fixed lines. No reply text reaches the agent as an instruction. The posted
text is fixed per provider; the command takes no free text.

`request-review` joins the `guarded-delivery` allow rule. With the GitHub agent identity on, the
comment comes from the bot, which agents may already post as. Without the identity, it would post
as the user without a prompt, where `gh pr comment` prompts today. The user accepted that on
December 1: the text is fixed, and `pr-body` already edits pull requests as the user.

### Skill and rule changes

| File | Change |
| --- | --- |
| `plan-execute/references/handoff.md`, Hand off | After step 6 updates the pull request, run `roborepo delivery request-review` and keep its line for the report |
| `plan-execute/references/handoff.md`, Mark ready | Before `pr-ready`, handle reviewer feedback by the shared rule, pushing fixes through Push and Watch CI. The step runs whether or not the pull request is then marked ready, so a capped Validator still hands over handled feedback |
| `plan-execute/references/pr-feedback.md` (new) | The verify, classify, fix, and report steps of the feedback rule, moved out of `plan-review/SKILL.md` so both skills link one copy |
| `plan-review/SKILL.md` | Link the shared rule, keeping its own record exceptions |
| `globals/system/rules/shared/09-deliver-finished-work.md` | After opening a pull request, run `roborepo delivery request-review` |
| `plan-execute/references/final-report.md` | A Review line carrying the command's output |

None of them names CodeRabbit.

## Implementation plan

- [ ] Add reading a pull request's comments and head commit time, and posting a comment, to
      `modules/forge/github.mjs`.
- [ ] Write `modules/delivery/reviewers/coderabbit.mjs` with `assess`, `requestText`, and
      `classifyReply`, matching the markers and phrases in Context.
- [ ] Write `modules/delivery/review-requests.mjs`: the registry, the 20-second wait for reviewer
      comments, the post, the 60-second reply wait, and the output
      lines.
- [ ] Add `request-review` to `scripts/cli/delivery.mjs` and its usage line, with a command
      definition beside the others in `manifests/platform/cli/command-definitions/delivery/`.
- [ ] Add `roborepo delivery request-review` to the `guarded-delivery` rule and regenerate the
      rendered permissions.
- [ ] Move the pull request feedback rule into `plan-execute/references/pr-feedback.md` and link
      it from both skills.
- [ ] Update the handoff, plan-review, final-report, and delivery rule text, and their pins in
      `scripts/test/plan-suite-skills-check.mjs`.
- [ ] Update the docs under Documentation impact.

## Validation

Tests, each written to fail before the change:

- `scripts/test/coderabbit-reviewer-check.mjs` (new): `assess` and `classifyReply` on comment
  fixtures copied from pull requests 83, 84, 94, 95, and 97. Cover no CodeRabbit comment, a
  summary comment without the stars sentence, a request already made at this head, a request older
  than the head, accepted, rate-limited, an unknown "Action not completed" reply, and no reply.
- `scripts/test/delivery-operations-check.mjs`: `request-review` with a fake `gh` on `PATH` posts
  exactly one comment, prints the classified line, posts nothing on a second run at the same head,
  exits 0 when rate-limited, and refuses a pull request whose head differs from the pushed commit.
  It also covers: the second run's line carries the `already requested:` prefix; on a pull request
  under a minute old with no reviewer comment yet, it waits and then posts once the comment
  appears; and it exits 1 when the fake `gh` fails as if GitHub were unreachable. Both waits and
  their poll interval are passed into `review-requests.mjs`, so the test shortens them to
  milliseconds, and the fake `gh` returns a sequence of `pr view` responses, so a comment can
  appear on a later read.
- A provider registered only in a test proves the command runs any provider in `PROVIDERS` and
  names none.
- `node scripts/test/plan-suite-skills-check.mjs` passes with pins for: `request-review` in Hand
  off, the feedback step before Mark ready, both skills linking `pr-feedback.md`, and the
  delivery rule's new line.
- `bash scripts/doctor.sh --quiet` passes. CI runs the full gate, because skills, rules, and rendered
  permissions are generated outputs.

## Not tested

- [ ] A real plan run requests a review at its hand-off push, handles the feedback before marking
      the pull request ready, and the report shows CodeRabbit's answer. Needs a person: it spends a
      review from the repo's hourly allowance, and the user decides when.
- [ ] CodeRabbit honors `@coderabbitai review` on a draft pull request. If it refuses, the request
      moves to Mark ready or a retry is added there. Needs a person: same reason.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The hand-off requests a review once the code is complete; `/plan-execute` handles reviewer feedback before marking the pull request ready |
| `docs/user/reference/roborepo-cli.md` | The `delivery request-review` row |
| `docs/internal/friction-reduction-ledger.md` | Reword the review-request row (it still says request at open, with retry) and mark it planned, with this plan |

## Risks

| Risk | Mitigation |
| --- | --- |
| CodeRabbit changes its reply wording or markers | Unknown replies classify as `refused` or `pending` and say "check the pull request"; fixtures make the change visible in one test |
| Parallel plans handing off at once exhaust the hourly allowance | Each is reported as rate-limited; the user re-requests. Automatic retry is the revisit condition |
| The review outlasts Watch CI | Mark ready reports it as running and proceeds; `/plan-review` handles the late feedback |
| Fix commits made for the reviewer's feedback go unreviewed by it | `/plan-review` reviews them; a sent-back run requests again at its next hand-off |
| The 60-second wait slows the handoff | Replies have arrived within 10 seconds on every observed request; the wait ends as soon as a reply appears |

## Decision Log

- 2026-12-01, the user: request the review when the code is complete, at the hand-off push, so
  `/plan-execute` delivers code to `/plan-review` with the reviewer's feedback already handled.
  Requesting at draft creation was rejected: it reviews only the first commit. Requesting only at
  ready was rejected: its feedback would land on `/plan-review`.
- 2026-12-01, the user: without the bot identity, the command may comment as the user without a
  prompt.
- 2026-12-01, agent: no automatic second request at Mark ready after a refusal. Whether CodeRabbit
  refuses requests on drafts is unverified, so a refusal is reported for the user to re-request,
  like a rate limit, until the draft check in Not tested settles it.
