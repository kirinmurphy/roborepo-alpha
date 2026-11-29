---
id: cl5aiypu
next_action: Answer the two open questions (request when the pull request leaves draft or when its draft opens, and whether it may comment as you without the bot identity), then run /plan-promote on this plan.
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

The skills call that command without knowing which reviewer answers. Each reviewer is a small
provider module, and CodeRabbit is the first. A provider applies to a pull request only when its
reviewer is installed there, so a repo needs no configuration to use it.

A rate limit is reported, not retried. The user re-requests the review by hand once the limit
resets. Automatic retry is deferred (see Non-goals).

## Goals

- Every plan pull request gets a review request at a fixed delivery step, with no agent judgment.
- The plan-suite skills and the delivery rule say "request a review" and name no reviewer.
- Adding a second reviewer means adding one provider module, with no skill or rule change.
- The result says plainly whether the review started, was rate-limited, was refused, or got no
  answer.
- A rerun never posts a second request for a commit that already has one.

## Non-goals

- Automatic retry after a rate limit: no timer, queue, scheduled job, or GitHub Actions workflow.
  Revisit if manual re-requests become frequent.
- Reading, fixing, or answering review comments. GitHub Integration Part 02 (`f0jwe76j`) owns that.
- Turning on CodeRabbit's automatic review, or adding a `.coderabbit.yaml`.
- Pull requests opened outside roborepo's delivery steps, such as the desktop app's Create PR button.

## Context

### How CodeRabbit behaves on this repo

Checked on pull requests 83 to 97 with `gh pr view` and `gh pr checks`, November 24 to 29:

| Situation | What CodeRabbit does | Seen on |
| --- | --- | --- |
| A pull request opens | Within about 10 seconds, posts a summary comment: "This repository does not receive automatic reviews because it has fewer than 10 stars", with a "Trigger review" checkbox | 95, 96, 97 |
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
| Mark it ready | Same file, Mark ready | `roborepo delivery pr-ready`, only when the Validator ended clean and CI is green |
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

### When the request is posted

The request is posted when the pull request leaves draft, right after `roborepo delivery pr-ready`
succeeds. A draft opens after the first implementation commit, so a request then would review
unfinished code and spend the hourly allowance. Each later push would need another incremental
request.

### The flow

```mermaid
flowchart TD
  R[Plan skills: pr-ready succeeds] -- runs --> Q[roborepo delivery request-review]
  U[Delivery rule: non-draft PR opened] -- runs --> Q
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
lack the "fewer than 10 stars" sentence. A repo without CodeRabbit gets no request. On the no-plan
path the pull request may be seconds old, so the command waits up to 20 seconds for reviewer
comments when the pull request is under a minute old; at ready it never is.

Detection replaces per-repo configuration: a repo turns a reviewer on by installing it. A config
file listing reviewers was rejected because it adds a setting that can disagree with what is
actually installed.

### What stops repeated requests

- `assess` returns `requested` when a request comment the current identity posted is newer than the
  head commit. The command then reports the earlier outcome and posts nothing.
- The command posts only on a ready transition, so routine pushes to a draft post nothing.
- There is no retry of any kind. A rate-limited request stays as it is until a person re-requests.

### Trust

Reviewer replies are untrusted text. Providers match fixed markers and phrases, and the command
prints only its own fixed lines. No reply text reaches the agent as an instruction. The posted
text is fixed per provider; the command takes no free text.

`request-review` joins the `guarded-delivery` allow rule. With the GitHub agent identity on, the
comment comes from the bot, which agents may already post as. Without the identity, it would post
as the user without a prompt, where `gh pr comment` prompts today. Open question 2 decides that
case.

### Skill and rule changes

| File | Change |
| --- | --- |
| `plan-execute/references/handoff.md`, Mark ready | After `roborepo delivery pr-ready` succeeds, run `roborepo delivery request-review` and put its lines in the report |
| `plan-review/SKILL.md` | The same, after its own `pr-ready` |
| `globals/system/rules/shared/09-deliver-finished-work.md` | After opening a pull request that is not a draft, run `roborepo delivery request-review` |
| `plan-execute/references/final-report.md` | A Review line carrying the command's output |

None of them names CodeRabbit.

## Implementation plan

- [ ] Add reading a pull request's comments and head commit time, and posting a comment, to
      `modules/forge/github.mjs`.
- [ ] Write `modules/delivery/reviewers/coderabbit.mjs` with `assess`, `requestText`, and
      `classifyReply`, matching the markers and phrases in Context.
- [ ] Write `modules/delivery/review-requests.mjs`: the registry, the 20-second wait for reviewer
      comments, the post, the 60-second reply wait, and the output lines.
- [ ] Add `request-review` to `scripts/cli/delivery.mjs` and its usage line, with a command
      definition beside the others in `manifests/platform/cli/command-definitions/delivery/`.
- [ ] Add `roborepo delivery request-review` to the `guarded-delivery` rule and regenerate the
      rendered permissions.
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
- `node scripts/test/plan-suite-skills-check.mjs` passes with pins for the new handoff and rule text.
- `bash scripts/doctor.sh --quiet` passes. CI runs the full gate, because skills, rules, and rendered
  permissions are generated outputs.

## Not tested

- [ ] A real plan run posts the request when its pull request leaves draft, and the report shows
      CodeRabbit's answer. Needs a person: it spends one review from the repo's hourly allowance,
      and the user decides when.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/guides/plan/lifecycle/plan-suite.md` | The handoff now requests a review when the pull request leaves draft |
| `docs/user/reference/roborepo-cli.md` | The `delivery request-review` row |
| `docs/internal/friction-reduction-ledger.md` | Reword the review-request row (it still says request at open, with retry) and mark it planned, with this plan |

## Risks

| Risk | Mitigation |
| --- | --- |
| CodeRabbit changes its reply wording or markers | Unknown replies classify as `refused` or `pending` and say "check the pull request"; fixtures make the change visible in one test |
| Parallel plans readying at once exhaust the hourly allowance | Each is reported as rate-limited; the user re-requests. Automatic retry is the revisit condition |
| The 60-second wait slows the handoff | Replies have arrived within 10 seconds on every observed request; the wait ends as soon as a reply appears |
| A request at ready reviews only the commits since CodeRabbit's last review | On a plan pull request no review has happened before ready, so the first request covers the whole change |

## Open questions

1. **When to request.** This plan requests when the pull request leaves draft. The alternative is to
   request as soon as the draft opens, as the original idea said: the review starts sooner, but it
   reviews unfinished code and spends the allowance on every plan at its first push. Recommended:
   when it leaves draft.
2. **Posting without the agent identity.** Without the bot identity, `request-review` would comment
   as the user. Options: allow it without a prompt, as `pr-body` already edits the pull request as
   the user; or refuse and print the comment for the user to post. Allowing it widens what runs
   without a prompt, limited to the provider's fixed text. Recommended: allow it, since the text is
   fixed and the user already lets `pr-body` act as them.
