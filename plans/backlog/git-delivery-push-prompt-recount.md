---
id: p1o5lnxt
next_action: Nothing can run before 2027-01-05; on or after that date, run the two permission-prompt counts under Implementation plan in the primary checkout and record both weeks' figures in this plan with /plan-write.
blocked_by: []
depends_on: []
related: [vttxofoy]
reviewed_commit:
worktree:
---

# Measure Whether the Delivery Command Cut Push Prompts and Retries

## Summary

The delivery command, `roborepo delivery next`, merged on 2026-12-29 (pull request 201, commit
`374f2922`). Its plan, A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`), kept
`git push` as a plain command the agent runs, and claimed this removes up to 7 permission prompts
and 136 refused calls a week. That saving has not been measured.

This plan holds the measurement: count permission prompts and hook refusals for the first week
after the merge, compare them with the week counted before it, and record both. It changes no code.

**Nothing here can run before 2027-01-05**, the first day after the week being counted ends.

## Terms

| Term | Meaning |
| --- | --- |
| Permission prompt | A tool call that stopped and waited for the user to allow or reject it |
| Push guard | The hook in `globals/system/safeguards/push-guard.mjs` that reads each shell call and allows, asks about, or refuses one that could push |
| Hook refusal | A call the push guard rejected outright. It raises no prompt; the agent retries, so each one costs a round trip |
| The counter | `scripts/dev/count-permission-prompts.mjs`, which reads Claude transcripts on this machine and tallies prompts and hook refusals for a range of days |
| Baseline week | 2026-12-20 to 2026-12-26, counted before the merge |
| Recount week | 2026-12-29 to 2027-01-04, the first seven days with the delivery command |

## Context

### Why the saving is unmeasured

The delivery plan chose between two ways to push (its Decisions, item 2):

| Option | What it is | Saving it claimed |
| --- | --- | --- |
| A, chosen | The agent runs a plain `git push`, alone in its shell call, as the command's `push` action prints it | Up to 7 prompts and 136 retries a week, "as far as agents follow the kept sentence" |
| B, turned down | `delivery next` pushes itself, calling the push guard's decision | The same upper bounds by construction, because no agent-written call holds a delivery push |

Option A's saving depends on agents writing the push the way the rule says. Option B's does not,
but it adds a second path to a hosted remote in a script the guard cannot read. The delivery plan
planned to run the counter again a week after the merge to see whether A's saving appeared. That
check was removed from the delivery plan on 2026-12-29, on the user's decision, so the plan could
close without waiting a week (its Decision Log). It moved here.

### The baseline week

Measured before the merge, in the primary checkout, with
`node scripts/dev/count-permission-prompts.mjs --since 2026-12-20 --until 2026-12-26`:

| Count | Figure |
| --- | --- |
| Permission prompts | 83, in 30 sessions: 74 allowed, 8 rejected, 1 aborted |
| From Bash | 74: ask rule 29, push guard 28, delete guard 17 |

The counter labels a prompt "push guard" whenever the push guard hook asked about something other
than a delete, whether or not a push was involved. Read against the hook's reasons, the 28 split
this way:

| Reason the hook gave | Prompts | About a push? |
| --- | --- | --- |
| A command shares its shell call with another command, a substitution, a heredoc, or a second line | 13 | No. The hook asks this only for `roborepo update`, `roborepo delivery post-merge`, and `roborepo web` |
| The command would apply agent permission changes not yet approved | 5 | No. The same three commands |
| The call holds options the hook cannot read | 2 | No. The same three commands |
| A heredoc in the call unbalances the quotes the hook reads | 7 | Unknown. Whether those calls held a push was not checked |
| The push deletes a remote branch | 1 | Yes, and not a delivery push |

So at most 7 of the 28 came from how a push was written. Hook refusals that week:

| Hook refusal | Count |
| --- | --- |
| A push behind a wrapper, subshell, substitution, script string, or alias | 117 |
| A word the shell can turn into a push | 14 |
| A script fed to an interpreter through a heredoc whose body mentions a push | 5 |
| Total | 136 |

The counter does not say which task a call belonged to, so 7 prompts and 136 retries are upper
bounds on what the delivery change could remove.

### What the counter reports

The counter takes `--since` and `--until` (local calendar days, both inclusive), `--json`, and
`--root`. Its text report has the sections this plan reads: the `Prompts:` line, "By outcome",
"Bash by cause", "Bash by reason" (each push guard prompt with the hook's reason), and "Hook
refusals by reason (no prompt)". It reads Claude transcripts only, from this machine, so it must
run in the primary checkout on the machine the baseline was counted on.

## Goals

- Both weeks' figures are recorded in this plan, in the same table shape, including the refusal
  counts.
- The plan states whether the expectation held, and if not, what to revisit.

## Non-goals

- Changing the delivery command, the push guard, or the counter.
- Counting prompts in Codex or OpenCode sessions; the counter reads Claude transcripts only.
- Fixes for harness deviations in the delivery command, which separate work is planning.

## Implementation plan

Run on or after 2027-01-05, in the primary checkout.

- [ ] Run `node scripts/dev/count-permission-prompts.mjs --since 2026-12-29 --until 2027-01-04`
      and keep its whole output.
- [ ] Run `node scripts/dev/count-permission-prompts.mjs --since 2026-12-20 --until 2026-12-26`
      again. If its figures differ from the baseline under Context, record both and say so:
      transcripts from that week may have been removed since.
- [ ] Split the recount week's push guard prompts by reason, from "Bash by reason", into the five
      rows of the baseline table, adding a row for any new reason.
- [ ] Sort the recount week's hook refusals into the three baseline rows, adding a row for any new
      reason.
- [ ] Add a `## Results` section to this plan with the two weeks side by side: prompts, sessions,
      outcomes, Bash by cause, the push guard split, and the refusals. Include prompts per session
      for each week.
- [ ] State the verdict under `## Results`, using the table under Validation.

## Validation

The expectation carried over from the delivery plan: **no more push guard prompts in the recount
week than the 28 in the baseline week.**

The 28 include 20 prompts the delivery change could not touch, so the verdict also reads the rows
it could:

| Recount week shows | Verdict | What to do |
| --- | --- | --- |
| Push guard prompts at or under 28, and both the unbalanced-heredoc prompts (7) and the refusals (136) lower than baseline | Option A's saving appeared | Record it. Nothing to revisit |
| Push guard prompts at or under 28, but those two rows not lower | The expectation held but the saving did not appear | Record it, and read which refusal reasons remain: they show how agents still write pushes |
| Push guard prompts over 28, or those two rows higher than baseline | Worse | Revisit the delivery plan's Decisions, item 2: propose option B, where `delivery next` pushes through the push guard's decision, as new work. First check under "Bash by reason" whether the rise comes from pushes or from the three commands neither option changes |

The measurement is done when `## Results` holds both weeks' figures and one verdict.

## Risks

- **The weeks are not alike.** The recount week spans the New Year holiday, and 2026-12-29 is the
  merge day itself, so part of that day ran the old rule. Fewer sessions lower every count.
  Prompts per session, and refusals set against the sessions counted, keep a quiet week from
  reading as a saving.
- **The counts are upper bounds.** The counter cannot tie a call to a delivery task, so a change
  in either direction can come from other work.
- **One week is a small sample.** A verdict of "worse" is a reason to look at the reasons, not
  proof that option A failed.

## Documentation impact

No reader-facing doc is affected: this plan records a measurement and changes no behavior. The
figures stay in this plan; the delivery plan is closed and is not edited.

## Open questions

- **How this plan ends.** It produces no code change, so no pull request will merge, and
  `/plan-close` expects one. Recommended: once `## Results` is saved, retire it with
  `/plan-archive`, giving "measurement recorded" as the reason. This does not block the
  measurement.
