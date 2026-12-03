---
id: cl5aiypu
next_action: Approved at 43c3e935; the owner merges pull request 111, then runs /plan-close on this plan.
blocked_by: []
depends_on: ["m7gjz0p6"]
related: ["i5mnkm7z", "f0jwe76j", "w7vls1yk", "0ubk9sug", "kqgr1d65"]
reviewed_commit: 2214d9e266c6aa56fd31ef2e636e9515b08882c0
worktree: git-github-04-review-request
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
already seen. `/plan-review` asks once more before it requests the human's approval, so the
reviewer also sees the commits review added, and a request that did not start gets another try. A
pull request opened without a plan holds finished code, so it gets the request the moment it opens.

The skills call that command without knowing which reviewer answers. Each reviewer is a small
provider module, and CodeRabbit is the first. A provider applies to a pull request only when its
reviewer is installed there, so a repo needs no configuration to use it.

A rate limit, a refusal, or an unanswered request is reported, not retried on a timer. The next
run of the command, at the next hand-off or at `/plan-review`, asks again; between runs the user
can re-request by hand. Retry on a timer is deferred (see Non-goals).

## Goals

- Every plan pull request gets a review request when its code is complete, and every pull request
  opened without a plan gets one when it opens, with no agent judgment.
- `/plan-execute` hands `/plan-review` code whose reviewer feedback it has already handled.
- `/plan-review` requests a review before it asks for approval whenever the reviewer has not seen
  the current head, or the last request at that head did not start a review, and handles the
  feedback before asking.
- The plan-suite skills and the delivery rule say "request a review" and name no reviewer.
- Adding a second reviewer means adding one provider module, with no skill or rule change.
- The result says plainly whether the review started, was rate-limited, was refused, or got no
  answer.
- A rerun never posts a second request for a commit whose review already started, or whose
  request is still waiting for its reply.

## Non-goals

- Retry on a timer after a rate limit or a refusal: no timer, queue, scheduled job, GitHub Actions
  workflow, or second request at Mark ready. A request is retried only when the command runs again
  at a hand-off or in `/plan-review`. Revisit if manual re-requests become frequent.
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

### The forge provider layer this plan builds on

"Git Hosts as Providers, Each With Its Own Agent Account" (`m7gjz0p6`) is in review as pull request
kirinmurphy/roborepo-alpha#96 and has not merged. It puts each Git host behind a **forge provider**
and changes the code this plan extends:

| On `main` today | After pull request 96 |
| --- | --- |
| `modules/forge/github.mjs` holds the `gh` runner | `modules/forge/providers/github/client.mjs` holds it; only a forge provider's own folder runs its CLI |
| `modules/delivery/operations.mjs` calls `gh` through `forgeClient("github.com")` | It finds the remote's forge provider and calls that provider's `pull-requests` methods |
| No list of pull request operations | `modules/forge/contract.mjs` lists the methods the `pull-requests` capability requires and refuses, at load, a provider that lacks one |
| No check of a forge provider's methods | `scripts/test/forge-provider-contract-check.mjs` fails when the GitHub forge provider lacks a required method |

That plan left posting a comment out of the `pull-requests` capability for this plan to add, and
says this plan should depend on it. This plan therefore starts after pull request 96 merges, and
its touchpoints below name that layout. Its first task rechecks them against `main`, since the pull
request can still change in review.

From here on, "provider" alone means a reviewer provider, the adapter for one review bot. The Git
host adapter is always called a forge provider.

## Proposed design

### When the request is posted, and who handles the feedback

| Moment | Request | Feedback handled by |
| --- | --- | --- |
| `/plan-execute`'s Hand off push (step 5), after the pull request is updated (step 6) and before Watch CI | Always; the code is complete and the Validator has finished | `/plan-execute`, before Mark ready |
| `/plan-review`, step 6, before it asks for approval | When the reviewer has not seen the head, or the last request there did not start a review | `/plan-review`, before it asks for approval |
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
through Hand off, so they post no review request; `/plan-review` reviews them and requests a
review of them before approval.

That rule moves to a shared reference; each skill keeps its own exceptions, such as
`/plan-review`'s `### Verification` line for a CI failure that bears on approval.

A review may not have arrived by Mark ready. `/plan-execute` treats it as not arrived when the
line was `review started` and, after the newest request comment on the pull request, the account
that replied to it has posted no review and no comment other than that reply. Anyone else's
activity, such as a CI bot's comment or a reply on a review thread, does not count. It reads both
with `gh pr view --json reviews,comments` and needs no reviewer name. It reports that and does not
hold up the ready step; the feedback reaches `/plan-review`.

### The request before approval

`/plan-review` fixes findings and pushes commits the hand-off review never saw, and the hand-off
request may have been rate-limited, refused, or unanswered. So once step 5's fixes are pushed, and
before step 6 confirms CI and asks for approval, `/plan-review` runs `roborepo delivery
request-review`. The command decides whether a request is needed, so the skill states no
condition: it posts when the head has commits newer than the last request, or when the last request
at this head did not start a review, and otherwise reports the earlier outcome.

The review usually finishes while `/plan-review` waits for CI at the same head (CodeRabbit took
9 minutes on pull request 111). `/plan-review` then handles the feedback by the shared rule before
it asks for approval. Fixes made for that feedback go out through step 5 and post no further
request in that run, so one `/plan-review` run spends at most one review. A review still not
arrived when CI is green, by the rule in `pr-feedback.md`, is named in the review packet as not
arrived, and approval is still asked; the next `/plan-review` run requests again for any later
commits.

Whether CodeRabbit honors a request on a draft was unverified when this plan was written. It does not review drafts
automatically (drafts 91 and 92 say "Draft PR not reviewed"), but draft 101 was reviewed by some
trigger. A refusal is reported like any other. The next run of the command, at a hand-off or in
`/plan-review`, asks again, or the user re-requests. On pull request 111, CodeRabbit honored a
request on a draft (Not tested, settled).

### The flow

```mermaid
flowchart TD
  R[Plan hand-off: final push, PR updated] -- runs --> Q[roborepo delivery request-review]
  U[Delivery rule: PR opened] -- runs --> Q
  RV[Plan review: before asking approval] -- runs --> Q
  Q -- starts by --> T[Check the PR matches the pushed head]
  T -- finds the PR under a minute old --> V[Wait up to 20 s for reviewer comments]
  T -- finds an older PR --> P
  V -- hands the comments to --> P{Each registered provider: assess}
  P -- returns absent --> N[Skip, say nothing]
  P -- returns requested --> D[Report the earlier outcome, post nothing]
  P -- returns retry --> C
  P -- returns needed --> C[Post the provider's fixed request comment]
  C -- is followed by --> W[Wait up to 60 s for the reviewer's reply]
  W -- classifies into --> S[Report started, rate-limited, refused, or no answer]
```

### The command

`roborepo delivery request-review` takes no arguments. It resolves the pull request through
`currentPullRequest`, as the other operations do, then runs every registered provider in turn and
prints one line per provider that applies. Each line is built from the provider's `label` and
`requestText`; the table shows CodeRabbit's:

| Outcome | Line printed |
| --- | --- |
| Started | `CodeRabbit: review started` |
| Rate-limited | `CodeRabbit: rate-limited. Re-request it later with "@coderabbitai review"` |
| Refused for another reason | `CodeRabbit: request not completed. Check the pull request` |
| No reply within 60 seconds | `CodeRabbit: no answer within 60 s. Check the pull request` |
| Already requested at this head, and the review started or the reply is still within the 60-second wait | The line for the earlier request's outcome, prefixed `already requested:` |
| Requested at this head before, but rate-limited, refused, or unanswered after 60 seconds | Posts a new request and prints its outcome line, as for a first request |

No wait time is reported. The reply to a rate-limited request states none (pull request 94), and
the summary comment's "available in N minutes" (pull request 83) may be days old by the time a
pull request is ready.

It exits 0 for every outcome in the table, because a review that could not start does not make
delivery fail. It exits 1 when `currentPullRequest` refuses the pull request, or when the Git host
cannot be reached.

The function behind the command, in `review-requests.mjs`, takes the provider list, both waits, and
the poll interval as parameters. The CLI passes none, so it gets `PROVIDERS`, 20 and 60 seconds,
and a 2-second poll. Tests pass their own provider and millisecond waits.

### The provider interface

A provider is a module that exports an object with these fields:

| Field | Purpose |
| --- | --- |
| `id`, `label` | Name used in output, for example `CodeRabbit` |
| `assess(comments, headCommittedAt, now)` | Pure. Returns `absent` (the reviewer has not commented); `requested` with that request's time, when the newest request the current identity posted after the head commit got a `started` reply, or has no reply yet and is under 60 seconds old; `retry` with that request's time, when it was rate-limited, refused, or unanswered for 60 seconds; or `needed`, when there is no request after the head commit |
| `requestText` | The fixed comment the command posts, `@coderabbitai review` for CodeRabbit |
| `classifyReply(comments, requestedAt)` | Pure. Finds the reviewer's reply, a comment of its own after the request that carries its command-reply marker, and returns `started` or `rate-limited` for the phrases it knows, `refused` for any other reply, and `pending` when there is no reply |

For a `requested` result, the command calls `classifyReply` with that request's time to report
the earlier outcome. A `retry` result posts as `needed` does. `assess` uses `classifyReply` to judge
the earlier request, so the two always agree on what a reply means. `now` is `Date.now()`, read on
each `assess` call; a request's age is `now` minus its `createdAt` from the host, and an unanswered
request becomes `retry` once that age is at least 60 seconds.

Providers never call `gh`. The command reaches the pull request through two new methods of the
forge `pull-requests` capability, so a reviewer that also works on another Git host needs no change
here:

| New forge method | GitHub implementation | Returns |
| --- | --- | --- |
| Read the conversation | `gh pr view <number> --repo <repo> --json comments,commits,createdAt` | Each comment's author login, body, creation time, and whether the current identity wrote it (`viewerDidAuthor`); the head commit's `committedDate`; when the pull request was opened |
| `comment` | `gh pr comment <number> --repo <repo> --body-file -` | Nothing |

`comment` is the name the forge provider plan reserved; the read method's name is the implementer's
choice. Both join the capability's required methods in `modules/forge/contract.mjs`, so a later
forge provider that offers pull requests must supply them. Keeping reviewer providers pure makes each one testable with
recorded comments and keeps `gh` inside the GitHub forge provider.

### Where providers live

| Piece | Location | Owns |
| --- | --- | --- |
| Registry and command flow | `modules/delivery/review-requests.mjs` | A `PROVIDERS` list, the per-provider loop, the 20- and 60-second waits, the output lines |
| CodeRabbit provider | `modules/delivery/reviewers/coderabbit.mjs` | The request text and the markers and phrases it matches |
| Forge methods | `modules/forge/contract.mjs`, `modules/forge/providers/github/pull-requests.mjs` | Reading a pull request's comments, head commit time, and opened time; posting a comment |
| CLI entry | `scripts/cli/delivery.mjs` | Accepting `request-review` and printing the result |

### When a provider applies

A provider applies only when its reviewer has commented on the pull request. CodeRabbit applies
when `coderabbitai` has posted its summary comment, recognized by its hidden
`summarize by coderabbit.ai` marker rather than its wording, which varies: pull requests 83 and 94
lack the "fewer than 10 stars" sentence. Draft pull requests 91, 92, and 101 carry the marker too,
which matters because the hand-off request lands on a draft. A repo without CodeRabbit gets no
request. On the
no-plan path the pull request is seconds old and CodeRabbit's summary comment may not exist yet, so
the command waits up to 20 seconds for reviewer comments when the pull request was opened under a
minute ago.

Detection replaces per-repo configuration: a repo turns a reviewer on by installing it.

### What stops repeated requests

- `assess` returns `requested` when the newest request the current identity posted after the head
  commit started a review, or is still within its 60-second reply wait. The command then reports
  the earlier outcome and posts nothing.
- The command runs only at a hand-off push, once per `/plan-review` run before approval, and when a
  pull request opens without a plan. Pushes during implementation, validation, and feedback fixes
  post nothing, so a plan spends at most one review per hand-off and one per `/plan-review` run.
- There is no timer. A rate-limited, refused, or unanswered request is asked again only at the next
  run of the command, or when a person re-requests.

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
| `plan-execute/references/pr-feedback.md` (new) | The verify, classify, fix, and report steps of the feedback rule, moved out of `plan-review/SKILL.md` so both skills link one copy. It says "automated reviewers" and drops the CodeRabbit name the rule carries today |
| `plan-review/SKILL.md` | Link the shared rule, keeping its own record exceptions |
| `plan-review/SKILL.md`, step 6 | After step 5's fixes are pushed and before CI is confirmed, run `roborepo delivery request-review` once per run; handle its feedback by the shared rule before asking for approval, and name the command's line, and whether the feedback was handled or has not arrived, in the review packet |
| `globals/system/rules/shared/09-deliver-finished-work.md` | After opening a pull request, run `roborepo delivery request-review` |
| `plan-execute/references/final-report.md` | A Review line carrying the command's output |

None of them names CodeRabbit.

## Implementation plan

- [x] Confirm pull request 96 has merged and that the paths in "The forge provider layer this plan
      builds on" exist on `main`. If a path or method name there changed in review, correct this
      plan's touchpoints before writing code.
- [x] Add the two forge methods, reading a pull request's comments, head commit time, and opened
      time, and `comment`, to the `pull-requests` required methods in `modules/forge/contract.mjs` and to
      `modules/forge/providers/github/pull-requests.mjs`.
- [x] Write `modules/delivery/reviewers/coderabbit.mjs` with `assess`, `requestText`, and
      `classifyReply`, matching the markers and phrases in Context.
- [x] Write `modules/delivery/review-requests.mjs`: the registry, the 20-second wait for reviewer
      comments, the post, the 60-second reply wait, and the output
      lines.
- [x] Add `request-review` to `scripts/cli/delivery.mjs` and its usage line, with a command
      definition beside the others in `manifests/platform/cli/command-definitions/delivery/`.
- [x] Add `roborepo delivery request-review` to the `guarded-delivery` rule in
      `manifests/inventory/agent-permissions.json`, name the review request in that rule's
      description, and regenerate the rendered permissions under `generated/`.
- [x] Register `coderabbit-reviewer-check.mjs` in `scripts/test/check-groups.json`, beside
      `delivery-operations-check.mjs`.
- [x] Move the pull request feedback rule into `plan-execute/references/pr-feedback.md` and link
      it from both skills.
- [x] Update the handoff, plan-review, final-report, and delivery rule text, and their pins in
      `scripts/test/plan-suite-skills-check.mjs`.
- [x] Update the docs under Documentation impact.
- [x] Make `assess` in `modules/delivery/reviewers/coderabbit.mjs` return `retry` when the newest
      request after the head commit was rate-limited, refused, or unanswered for 60 seconds, judged
      with `classifyReply`; keep `requested` for a started review or a reply still within the wait.
      Pass the current time in from `review-requests.mjs`, which posts on `retry` as on `needed`.
      After posting, `review-requests.mjs` reads the new request's time from `assess` whether it
      returns `requested` or `retry`, so a rate-limited or refused reply to the request just posted
      prints its own line, not "no answer".
- [x] Add the request before approval to `plan-review/SKILL.md` step 6, as "The request before
      approval" describes, and pin it in `scripts/test/plan-suite-skills-check.mjs`.
- [x] Reword "When a requested review has not arrived" in
      `plan-execute/references/pr-feedback.md` to cover any `request-review` run, the hand-off or
      `/plan-review`, judged from the newest request comment on the pull request, including a run
      whose line was `already requested: … review started` and posted nothing itself. Pin the
      change in `scripts/test/plan-suite-skills-check.mjs`.
- [x] Update the `request-review` description in `docs/user/reference/roborepo-cli.md` (a second run
      asks again after a rate limit, refusal, or no answer) and the review step in
      `docs/user/guides/plan/lifecycle/plan-suite.md`.

## Validation

Tests, each written to fail before the change:

- `scripts/test/coderabbit-reviewer-check.mjs` (new): `assess` and `classifyReply` on comment
  fixtures copied from pull requests 83, 84, 91, 94, 95, 97, and 101. Cover no CodeRabbit comment, a
  summary comment without the stars sentence, a draft's summary comment, a request already made at this head, a request older
  than the head, accepted, rate-limited, an unknown "Action not completed" reply, and no reply.
  `assess` returns `retry` for a request after the head that was rate-limited, refused, or
  unanswered for 60 seconds, and `requested` for one that started or is under 60 seconds old: an
  unanswered request 59 seconds old is `requested`, and one 60 seconds old is `retry`.
- `scripts/test/delivery-operations-check.mjs`: `request-review` with a fake `gh` on `PATH` posts
  exactly one comment, prints the classified line, posts nothing on a second run at the same head,
  exits 0 when rate-limited, and refuses a pull request whose head differs from the pushed commit.
  It also covers: the second run's line carries the `already requested:` prefix; on a pull request
  under a minute old with no reviewer comment yet, it waits and then posts once the comment
  appears; and it exits 1 when the fake `gh` fails as if GitHub were unreachable. With no reply by the end of
  the reply wait it prints the "no answer" line and exits 0; with no reviewer comment by the end of
  the first wait it posts nothing and prints nothing. The cases
  that wait call the function in `review-requests.mjs` directly, with the fake `gh` on `PATH` and
  millisecond waits; the others run the CLI. The fake `gh` returns a sequence of `pr view`
  responses, so a comment can appear on a later read. A second run at the same head after a
  rate-limited reply posts exactly one new request and prints its outcome without the
  `already requested:` prefix; with the fake reviewer replying "Action performed", that line is
  `CodeRabbit: review started`. A rate-limited reply to the request posted in the same run prints
  the rate-limited line, not the "no answer" line.
- A provider that only a test passes in proves the command runs whatever provider list it is given
  and names none.
- `node scripts/test/forge-provider-contract-check.mjs` passes with the two new methods required,
  which proves the GitHub forge provider supplies them. The check arrives with pull request 96.
- `node scripts/test/plan-suite-skills-check.mjs` passes with pins for: `request-review` in Hand
  off, the feedback step before Mark ready, both skills linking `pr-feedback.md`, the
  delivery rule's new line, and `request-review` in `/plan-review` step 6 before approval.
- `bash scripts/doctor.sh --quiet` passes. CI runs the full gate, because skills, rules, and rendered
  permissions are generated outputs.

## Not tested

- [x] A real plan run requests a review at its hand-off push, handles the feedback before marking
      the pull request ready, and the report shows CodeRabbit's answer. Steps: let `/plan-execute`
      hand off a plan whose pull request CodeRabbit has commented on. Expected: the hand-off prints
      `CodeRabbit: review started` (or a rate-limited line), the pull request carries one
      `@coderabbitai review` comment for that head, and the report's Review line shows the same
      line and whether the feedback was handled. Needs a person: it spends a review from the repo's
      hourly allowance, and the user decides when.
      — Moved by the user 2026-12-02 to the first plan handed off after this merges: "Settle at
      next hand-off". It cannot run before merge; the draft check below proved the real request
      and reply.
- [x] CodeRabbit honors `@coderabbitai review` on a draft pull request. Steps: on a draft pull
      request CodeRabbit has commented on, run `roborepo delivery request-review` from its branch's
      checkout. Expected: `CodeRabbit: review started`. If it prints `request not completed`
      instead, the request moves to Mark ready or a retry is added there. Needs a person: it spends
      a review from the repo's hourly allowance, and the user decides when.
      — Run by the user 2026-12-02 at e6c10ffe: on draft pull request 111,
      `node scripts/cli/main.mjs delivery request-review` → printed `CodeRabbit: review started`;
      one `@coderabbitai review` comment at 20:29:24Z, CodeRabbit replied "Action performed",
      "Review triggered." at 20:29:33Z.

- [x] A real `/plan-review` run requests a second review before asking for approval and handles
      its feedback. Steps: run `/plan-review` on a plan whose review added commits after the
      hand-off request. Expected: step 6 prints `CodeRabbit: review started` (or a rate-limited
      line), the pull request carries one new `@coderabbitai review` comment at the new head, and
      the review packet names that line and whether the feedback was handled. Needs a person: it
      spends a review from the repo's hourly allowance, and the user decides when.
      — Run with the user's go-ahead 2026-12-03 ("Post it now") at 6ca880fb: `node
      scripts/cli/main.mjs delivery request-review` → printed `CodeRabbit: review started`; one new
      `@coderabbitai review` comment at 16:24:15Z, reply "Action performed" at 16:24:22Z, review
      with 5 comments at 16:33:16Z. Feedback handled: 1 fixed (43c3e935), 4 skipped with reasons
      on the threads; the review packet in the session named the line and the outcome.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The hand-off requests a review once the code is complete; `/plan-execute` handles reviewer feedback before marking the pull request ready; `/plan-review` requests again before asking for approval when the reviewer has not seen the head or the last request did not start |
| `docs/user/reference/roborepo-cli.md` | The `delivery request-review` row; a second run asks again after a rate limit, refusal, or no answer |
| `docs/user/reference/config-control-panel.md` | Add `delivery request-review` to the `guarded-delivery` row |
| `docs/internal/cli-internals.md`, "Git host calls" | The two new `pull-requests` methods, and review requests as their caller. The section arrives with pull request 96 |
| `docs/internal/friction-reduction-ledger.md` | Reword the review-request row (it still says request at open, with retry) and mark it planned, with this plan |

## Risks

| Risk | Mitigation |
| --- | --- |
| CodeRabbit changes its reply wording or markers | A reply with new wording classifies as `refused`, and one whose marker changed as `pending`; both lines say "check the pull request", and fixtures make the change visible in one test |
| Parallel plans handing off at once exhaust the hourly allowance | Each is reported as rate-limited; `/plan-review` asks again before approval, and the user can re-request sooner. Timer-based retry is the revisit condition |
| The review requested in `/plan-review` sends feedback whose fixes add commits | Those fixes go out without a further request in that run; a later `/plan-review` run asks again for them |
| The review outlasts Watch CI | Mark ready reports that no review has arrived and proceeds; `/plan-review` handles the late feedback |
| Fix commits made for the reviewer's feedback go unreviewed by it | `/plan-review` reviews them and requests a review of them before approval |
| Pull request 96 changes its module layout before it merges | The first implementation task rechecks the touchpoints against `main` |
| A commit made before an earlier request but pushed after it is taken as already requested, because `assess` compares commit time with request time | Hand-off commits are made after the previous request in every flow this plan adds; the user can re-request by hand |
| `plans-review-server` (`kqgr1d65`, backlog) adds its own hand-off step after the same "Open or update the pull request" step | The two steps are independent; whichever plan lands second places its step after the other's |
| The local clock runs behind or ahead of GitHub, so an unanswered request's 60-second age is off | The error is the size of the skew, seconds on a synced machine; a too-early `retry` posts one extra request, and a too-late one reports the earlier outcome |
| The 60-second wait slows the handoff | Replies have arrived within 10 seconds on every observed request; the wait ends as soon as a reply appears |

## Completion

Closed 2026-12-03. Pull requests now ask their automated reviewer for a review without anyone
typing it. `roborepo delivery request-review` posts the request, waits briefly for the reviewer's
reply, and prints whether the review started, was rate-limited, was refused, or got no answer; a
later run asks again only when the last request did not start a review or the head has new commits.
`/plan-execute` runs it at the hand-off push and handles the feedback before marking the pull
request ready, `/plan-review` runs it once more before asking for approval, and the delivery rule
runs it when a pull request opens without a plan. CodeRabbit is the first reviewer provider, used
only on pull requests it has already commented on. Merged to `main` through
kirinmurphy/roborepo-alpha#111.

## Verification

- Completion gate: CI on `main` at the merge commit 2e7e2596 (push run 47160183269) did not
  finish: `check (ubuntu-latest)` and `check (macos-latest)` were cancelled during the parity gate
  when pull request 113 merged two minutes later; `windows-installer` passed. The merge commit's
  tree is identical to the reviewed and approved tip 43c3e935, whose pull request CI passed
  `check (ubuntu-latest)`, `check (macos-latest)`, and `windows-installer`; that result stands for
  the landed content.
- Focused tests on `main` at 2e7e2596, each `node scripts/test/<name>.mjs`, all pass:
  `coderabbit-reviewer-check`, `delivery-operations-check` (outside the Claude sandbox, as in
  review), `forge-provider-contract-check`, `plan-suite-skills-check`, `docs-reference-check`,
  `cli-command-catalog-check`.
- Plan claims checked against the code on `main`: `readConversation` and `comment` are required
  `pull-requests` methods in `modules/forge/contract.mjs`; `modules/delivery/reviewers/coderabbit.mjs`
  and `modules/delivery/review-requests.mjs` implement `assess` (with `retry`), `classifyReply`, the
  20- and 60-second waits, and the output lines as designed; `request-review` is in the
  `guarded-delivery` rule, the handoff, `/plan-review` step 6, and the delivery rule;
  `coderabbit-reviewer-check.mjs` is registered in `scripts/test/check-groups.json`.
- Implementation review over the landed change: no findings. Risk checkpoint touched: external
  integrations (GitHub comments); the posted text is fixed and reviewer replies are matched only
  against fixed markers and phrases.
- Docs of record checked against the landed code: `docs/user/guides/plan/lifecycle/plan-suite.md`,
  `docs/user/reference/roborepo-cli.md`, `docs/user/reference/config-control-panel.md`,
  `docs/internal/cli-internals.md` ("Git host calls"), and `docs/internal/friction-reduction-ledger.md`.
  No drift.
- Not tested: all three entries settled; the first was moved by the user to the first plan handed
  off after this merge.
- Approval: fresh, approved at 43c3e935d4999538dfd81cc6e70d9250d55b240a.
- Absorbing commit: 2e7e2596bfcd7e1a587c653236ee9e1252b14395
- Landing newly scanned with `roborepo plans landed cl5aiypu --json`: fork 6c5ed6fa, branch carried
  its own work.

## Review

### Findings
- [x] `docs/internal/friction-reduction-ledger.md` still said a rate limit or refusal is not retried — fixed (7def41de)
- [x] `docs/internal/cli-internals.md` described `assess` without `now` or the `retry` state — fixed (7def41de)
- [x] Proposed design's "not arrived" paragraph disagreed with `pr-feedback.md` after 43c3e935 — fixed in the plan record

### Verification
- Validation: clean on pass 1 at 697f4c3b (fresh-context subagent). Its two notes were not
  findings: the test's "no answer" wait now reads 1 s (fixed in the next commit), and the
  `gh pr view --json commits` paging limit is recorded in the Decision Log.
- Checks at 697f4c3b: `coderabbit-reviewer-check.mjs`, `delivery-operations-check.mjs`,
  `forge-provider-contract-check.mjs`, `forge-provider-parity-check.mjs`,
  `plan-suite-skills-check.mjs`, `cli-command-catalog-check.mjs`,
  `agent-permission-defaults-check.mjs`, `cli-surface-integration-check.mjs`,
  `docs-reference-check.mjs`, `render-agent-permissions.mjs --check`, and
  `bash scripts/doctor.sh --quiet` (99 checks) passed; `git diff --check` clean.
- Plan review 2026-12-02: base `main` had nothing new; no merge.
- CI on pull request 111 green at e6c10ffe: `check (ubuntu-latest)`, `check (macos-latest)`,
  `windows-installer`.
- Plan tests at e6c10ffe passed: `coderabbit-reviewer-check.mjs`,
  `delivery-operations-check.mjs`, `forge-provider-contract-check.mjs`,
  `plan-suite-skills-check.mjs`.
- Review Validator pass 1 at e6c10ffe (fresh-context subagent): clean, no blocking or actionable
  findings.

- Fixes after review at 125fdece (instructions and docs only, no code): `plan-suite-skills-check.mjs`,
  `docs-reference-check.mjs`, and `bash scripts/doctor.sh --quiet` (99 checks) passed. No second
  Validator pass: the fixes changed no code.
- CI at 125fdece: `check (ubuntu-latest)` and `windows-installer` passed; `check (macos-latest)` was
  cancelled twice because GitHub had no macOS runner ("not acquired by Runner"), so the code never
  ran there.
- In place of the macOS CI job, `npm run check` ran locally on macOS at 125fdece: 428 passed,
  1 failed (`cli-surface-integration-check.mjs`, the remote-sync menu assertion). That check passed
  alone on rerun, and Ubuntu CI passed it at the same commit. This branch does not touch remote
  sync, so the failure is a flaky test, not this plan's.

- Re-request work at 7586e214: `coderabbit-reviewer-check.mjs`, `plan-suite-skills-check.mjs`,
  `forge-provider-contract-check.mjs`, `docs-reference-check.mjs`, `cli-command-catalog-check.mjs`,
  `delivery-operations-check.mjs` (outside the sandbox; inside it an unrelated temp-folder cleanup
  fails), and `bash scripts/doctor.sh --quiet` (100 checks) passed.
- Validation: pass 1 at 7586e214 found two stale doc lines, fixed in 7def41de; clean on pass 2 at
  7def41de (fresh-context subagents).

- Hand-off 2026-12-02: merged `main` at 6ca880fb (one ledger conflict resolved), `bash scripts/doctor.sh --quiet` (99 checks) passed, CI green at 6ca880fb: `check (ubuntu-latest)`, `check (macos-latest)`, `windows-installer`. Pull request 111 marked ready.

- Plan review 2026-12-03 at 6ca880fb: base `main` (6c5ed6fa) had nothing new; no merge. CI green
  at 6ca880fb on pull request 111: `check (ubuntu-latest)`, `check (macos-latest)`,
  `windows-installer`. Plan tests passed: `coderabbit-reviewer-check.mjs`,
  `delivery-operations-check.mjs` (outside the sandbox), `forge-provider-contract-check.mjs`,
  `plan-suite-skills-check.mjs`, `docs-reference-check.mjs`.
- Review Validator pass 1 at 6ca880fb (fresh-context subagent): clean, no blocking or actionable
  findings.
- The automated reviewer last reviewed e6c10ffe; no request was posted for 7586e214, 7def41de, or
  6ca880fb, because the hand-off ran with the installed skills, which gain the request step only
  after merge.

- Pull request feedback 2026-12-03 at 6ca880fb: `roborepo delivery request-review` printed
  `CodeRabbit: review started` (one new request comment). One comment was valid and fixed in
  43c3e935 (`plan-suite-skills-check.mjs` and `bash scripts/doctor.sh --quiet`, 99 checks, passed).
- Review Validator pass 2 at 43c3e935 (fresh-context subagent): one actionable finding, this
  plan's "not arrived" design paragraph still described the old rule; fixed in the plan record.

- CI green at 43c3e935 on pull request 111: `check (ubuntu-latest)`, `check (macos-latest)`,
  `windows-installer`.
- Review Validator pass 3 at 43c3e935 (fresh-context subagent): clean, no blocking or actionable
  findings.

- Approval 2026-12-03: the user chose "Approve 43c3e935" in the /plan-review session, asked to approve this plan at commit 43c3e935 with CI green.

### Result
- Status: complete
- Reviewed implementation commit: 43c3e935d4999538dfd81cc6e70d9250d55b240a
- Base commit: 6c5ed6fa9a2ee712ced8c138c0e7b7d2c5d5c7a3

### Approval
- Decision: approved
- Reviewed implementation commit: 43c3e935d4999538dfd81cc6e70d9250d55b240a
- Confirmed by: human

## Decision Log

- 2026-12-01, the user: request the review when the code is complete, at the hand-off push, so
  `/plan-execute` delivers code to `/plan-review` with the reviewer's feedback already handled.
  Requesting at draft creation was rejected: it reviews only the first commit. Requesting only at
  ready was rejected: its feedback would land on `/plan-review`.
- Before 2026-12-01, original design: a reviewer is detected from its comments on the pull
  request. A config file listing reviewers was rejected because it adds a setting that can disagree
  with what is installed.
- 2026-12-01, the user: without the bot identity, the command may comment as the user without a
  prompt.
- 2026-12-01, the user: build after "Git Hosts as Providers" (`m7gjz0p6`, pull request 96) merges,
  with the GitHub calls as methods of its `pull-requests` capability. Building on `main` as it was
  on that date was rejected: both pull requests rewrite the delivery and GitHub modules, and the
  second to merge would have to absorb the other.
- 2026-12-01, agent: no automatic second request at Mark ready after a refusal. Whether CodeRabbit
  refuses requests on drafts is unverified, so a refusal is reported for the user to re-request,
  like a rate limit, until the draft check in Not tested settles it.
- 2026-12-02, agent: the forge read method is `readConversation(cwd, repo, number)`, returning
  `{ createdAt, commits: [{ oid, committedAt }], comments: [{ author, body, createdAt,
  viewerDidAuthor }] }`. The head commit time is taken from the commit whose `oid` is the pushed
  head, not the last list entry, and the command refuses (exit 1) when the list lacks it. Returning
  only the last commit's time was rejected: it trusts the list's order.
- 2026-12-02, agent: after posting, the request's time is read back from the host (the newest
  request by this identity after the head commit) rather than taken from the local clock, so a
  clock skew cannot pair the request with an older reply. Until the posted comment is visible the
  outcome counts as pending.
- 2026-12-02, agent: an earlier request still waiting for its reply (`already requested:` with no
  reply yet) gets the same 60-second reply wait as a new one, so a rerun right after a request
  reports the answer instead of "no answer".
- 2026-12-02, agent: the fake `gh` keeps the conversation in a state file that `pr view` reads and
  `pr comment` appends to (with the reviewer's configured reply), and can add the reviewer's
  summary after a set number of reads. The plan described a fixed sequence of `pr view`
  responses; the state file covers the same cases and also proves the second run sees the first
  run's comment.
- 2026-12-02, agent: the "no answer" line states the wait it used (`no answer within <n> s`), which
  is 60 s from the CLI; tests with millisecond waits print 0 s.
- 2026-12-02, agent: known limit, unverified: `gh pr view --json comments,commits` may return only
  a bounded page of conversation comments or commits on a very long pull request. A missed
  comment could post one extra request or print "no answer"; a head commit missing from the list
  makes the command exit 1 without requesting, visibly. No pull request on this repo has come near
  that size, so the read was kept simple rather than paged.
- 2026-12-02, agent: the comment fixtures in `scripts/test/fixtures/coderabbit-comments.json` keep
  each body's first 20 lines and replace CodeRabbit's dashboard and image links with
  `https://example.invalid/link`, so the fixture carries the markers and phrases without account
  links.
- 2026-12-02, the user: the real hand-off check is settled at the first plan hand-off after this
  plan merges, not before approval, because no other plan can hand off with this code until then.
- 2026-12-02, the user: `/plan-review` also requests a review before it asks for approval, both when
  the reviewer has not seen the current head and when the last request did not start a review
  (rate-limited, refused, or no answer). Built in this plan, not a follow-up, so the plan returns
  to active. This replaces the Non-goal that ruled out any second request; timer-based retry stays
  out.
- 2026-12-02, agent: after a `retry` posts, only a request newer than the one being retried
  answers the run; until it is visible the outcome is pending. Reading the newest request alone
  was rejected: the retried request, with its rate-limited or refused reply, stays visible and
  would be reported as this run's answer.
- 2026-12-02, agent: the 60-second "unanswered" threshold lives in the CodeRabbit provider, beside
  the reply phrases it judges, and `assess` takes `now` as a third argument defaulting to
  `Date.now()`, so tests pass a fixed time. Taking the threshold from the command's `replyWaitMs`
  was rejected: tests shorten that wait to milliseconds, which would make a fresh request read as
  unanswered.
- 2026-12-02, agent: handoff step 7's "a rate limit or refusal is not retried" was reworded to "not
  retried on a timer", with the next run asking again; it contradicted the new behavior. The fake
  `gh` now places a request after the newest comment, because its reviewer reply is stamped a
  second ahead and a quick rerun would otherwise read the previous reply as the new answer.
- 2026-12-02, agent: known limit, unverified: when CodeRabbit answers an earlier request more than
  60 seconds late, after a retry has posted, the late answer is read as the retry's answer. It needs
  a reviewer silent for a minute and then answering, never seen on this repo; the cost is one
  mislabelled outcome line, so the pairing was kept simple.
- 2026-12-03, agent: a requested review counts as arrived only on activity from the account that
  replied to the request. Counting any comment or review was rejected: a CI bot's comment or a
  reply on a review thread made a running review look arrived.
