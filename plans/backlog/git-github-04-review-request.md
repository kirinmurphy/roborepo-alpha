---
id: cl5aiypu
next_action: Decide whether the review request is posted when a pull request leaves draft (recommended) or as soon as its draft opens, then run /plan-promote on this plan.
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
- The result says plainly whether the review started, was rate-limited (with the wait time when the
  reviewer states one), was refused, or got no answer.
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
  R[roborepo delivery pr-ready succeeds] --> Q[roborepo delivery request-review]
  Q --> T[Check the pull request matches the pushed head]
  T --> P{For each registered provider: does it apply to this PR?}
  P -->|not installed| N[Skip, say nothing]
  P -->|automatic review is on| A[Report: reviews automatically, no request needed]
  P -->|already requested at this head| D[Report the earlier result, post nothing]
  P -->|applies| C[Post the provider's fixed request comment]
  C --> W[Wait up to 60 s for the reviewer's reply]
  W --> S[Report: started, rate-limited, refused, or no answer]
```

### The command

`roborepo delivery request-review` takes no arguments. It resolves the pull request through
`currentPullRequest`, as the other operations do, then runs every registered provider in turn and
prints one line per provider that applies:

```text
CodeRabbit: review started
CodeRabbit: rate-limited; next review available around 15:42 — re-request it then with "@coderabbitai review"
CodeRabbit: rate-limited, no wait time given — re-request it later with "@coderabbitai review"
CodeRabbit: no answer within 60 s — check the pull request
```

It exits 0 for every outcome above, because a review that could not start does not make delivery
fail. It exits 1 only when the pull request cannot be resolved or GitHub cannot be reached.

### The provider interface

A provider is a module that exports an object with these fields:

| Field | Purpose |
| --- | --- |
| `id`, `label` | Name used in output, for example `CodeRabbit` |
| `assess(comments, headCommit)` | Pure. From the pull request's comments and the head commit's time, returns `absent`, `automatic`, `requested` (with the earlier outcome), or `needed` |
| `requestText` | The fixed comment the command posts, `@coderabbitai review` for CodeRabbit |
| `classifyReply(comments, requestedAt)` | Pure. Finds the reviewer's reply after the request and returns `started`, `rate-limited` (with a time when one is stated), `refused`, or `pending` |

Providers never call `gh`. The command reads comments and posts through new functions in
`modules/forge/github.mjs`, and passes the comments to the provider. The comments are read through
the REST issue-comments endpoint, because it returns each comment's last-edit time, which the
summary comment's "available in N minutes" counts from. Keeping providers pure makes each one
testable with recorded comments and keeps `gh` in one module.

### Where providers live

| Piece | Location | Owns |
| --- | --- | --- |
| Registry and command flow | `modules/delivery/review-requests.mjs` | A `PROVIDERS` list, the per-provider loop, the 60-second wait, the output lines |
| CodeRabbit provider | `modules/delivery/reviewers/coderabbit.mjs` | The request text and the markers and phrases it matches |
| GitHub calls | `modules/forge/github.mjs` | Listing a pull request's comments with edit times, posting a comment |
| CLI entry | `scripts/cli/delivery.mjs` | Accepting `request-review` and printing the result |

A provider applies only when its reviewer has commented on the pull request. CodeRabbit applies
when `coderabbitai` has posted its summary comment, so a repo without CodeRabbit gets no request.
The command waits up to 20 seconds for that summary comment on a pull request that is less than
a minute old. Detection replaces per-repo configuration: a repo turns a reviewer on by installing
it. A config file listing reviewers was rejected because it adds a setting that can disagree with
what is actually installed.

### What stops repeated requests

- `assess` returns `requested` when a request comment from the current identity is newer than the
  head commit. The command then reports the earlier outcome and posts nothing.
- The command posts only on a ready transition, so routine pushes to a draft post nothing.
- There is no retry of any kind. A rate-limited request stays as it is until a person re-requests.

### Trust

Reviewer replies are untrusted text. Providers match fixed markers and phrases, and the command
prints only its own fixed lines plus a stated wait time parsed as a number. No reply text reaches
the agent as an instruction. The posted text is fixed per provider; the command takes no free text.

`request-review` joins the `guarded-delivery` allow rule. Without the GitHub agent identity, it
posts as the user without a prompt. That is the same trust `pr-body` already has, and it is limited
to the provider's fixed request text.

### Skill and rule changes

| File | Change |
| --- | --- |
| `plan-execute/references/handoff.md`, Mark ready | After `roborepo delivery pr-ready` succeeds, run `roborepo delivery request-review` and put its lines in the report |
| `plan-review/SKILL.md` | The same, after its own `pr-ready` |
| `globals/system/rules/shared/09-deliver-finished-work.md` | After opening a pull request that is not a draft, run `roborepo delivery request-review` |
| `plan-execute/references/final-report.md` | A Review line carrying the command's output |

None of them names CodeRabbit.

## Implementation plan

- [ ] Add comment listing (with edit times) and comment posting to `modules/forge/github.mjs`.
- [ ] Write `modules/delivery/reviewers/coderabbit.mjs` with `assess`, `requestText`, and
      `classifyReply`, matching the markers and phrases in Context.
- [ ] Write `modules/delivery/review-requests.mjs`: the registry, the summary-comment wait, the
      post, the 60-second reply wait, and the output lines.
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
  fixtures copied from pull requests 83, 84, 94, 95, and 97. Cover no CodeRabbit comment,
  automatic review on, a request already made at this head, a request older than the head,
  accepted, rate-limited with and without a wait time, an unknown "Action not completed" reply, and
  no reply.
- `scripts/test/delivery-operations-check.mjs`: `request-review` with a fake `gh` on `PATH` posts
  exactly one comment, prints the classified line, posts nothing on a second run at the same head,
  exits 0 when rate-limited, and refuses a pull request whose head differs from the pushed commit.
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
| `docs/internal/friction-reduction-ledger.md` | Mark the review-request row as planned, with this plan |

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
