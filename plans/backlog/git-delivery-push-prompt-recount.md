---
id: p1o5lnxt
next_action: Nothing can run before 2027-01-05; on or after that date, run the two permission-prompt counts under Implementation plan on the machine that counted the baseline and record both weeks' figures in this plan with /plan-write.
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
| Push guard | The hook in `globals/system/safeguards/push-guard.mjs`. It reads each shell call and allows, asks about, or refuses it. Most of its answers concern pushes and deletes; it also asks about three RoboRepo commands that can apply permission changes |
| Hook refusal | A call any hook rejected outright. It raises no prompt; the agent retries, so each one costs a round trip |
| Push refusal | A hook refusal whose reason names a push. Three such reasons appeared in the baseline week and are listed under The baseline week |
| Carried-over expectation | What the delivery plan expected of the recount: no more push guard prompts in the recount week than the 28 in the baseline week |
| The counter | `scripts/dev/count-permission-prompts.mjs`, which reads the Claude transcripts on this machine and tallies prompts and hook refusals for a range of days |
| Baseline week | 2026-12-20 to 2026-12-26, counted before the merge |
| Recount week | 2026-12-29 to 2027-01-04, the first seven days with the delivery command |
| The push sentence | The sentence the delivery rule keeps for agents: push with a plain `git push -u <remote> <branch>`, alone in its shell call |

## Context

### Why the saving is unmeasured

The delivery plan chose between two ways to push (its Decisions, item 2):

| Option | What it is | Saving it claimed |
| --- | --- | --- |
| A, chosen | The agent runs the plain `git push` that `delivery next` prints, alone in its shell call | Up to 7 prompts and 136 retries a week, as far as agents follow the push sentence |
| B, turned down | `delivery next` pushes itself, calling the push guard's decision | The same upper bounds by construction, because no agent-written call holds a delivery push |

Option A's saving depends on agents writing the push the way the rule says. Option B's does not,
but it adds a second path to a hosted remote in a script the guard cannot read. The delivery plan
planned to run the counter again a week after the merge to see whether A's saving appeared. That
check was removed from the delivery plan on 2026-12-29, on the user's decision, so the plan could
close without waiting a week (its Decision Log). It moved here.

### The baseline week

Measured before the merge, in the primary checkout, with:

```sh
node scripts/dev/count-permission-prompts.mjs --since 2026-12-20 --until 2026-12-26
```

| Count | Figure |
| --- | --- |
| Permission prompts | 83, in 30 sessions: 74 allowed, 8 rejected, 1 aborted |
| From Bash | 74: ask rule 29, push guard 28, delete guard 17 |

The counter's "push guard" label does not mean a push was involved. It labels a prompt "delete
guard" when the push guard's reason names a delete, except a push that deletes a remote branch,
and "push guard" for every other ask from that hook. Read against the hook's reasons, the 28 split
this way. The middle column is the wording to look for in the counter's "Bash by reason" section,
which prints the hook's own text with each backtick span replaced by `…`:

| Reason the hook gave | Wording in the counter's output | Prompts | About a push? |
| --- | --- | --- | --- |
| A command shares its shell call with another command, a substitution, a heredoc, or a second line | "shares this shell call with" | 13 | No. The hook asks this only for `roborepo update`, `roborepo delivery post-merge`, and `roborepo web` |
| The command would apply agent permission changes not yet approved, or ones the hook could not check against a merge | "would apply agent permission changes" | 5 | No. The same three commands |
| The call holds options the hook cannot read | "would apply options this hook cannot read" | 2 | No. The same three commands |
| A heredoc in the call unbalances the quotes the hook reads | "cannot tell which commands follow this heredoc" | 7 | Unknown. Whether those calls held a push was not checked |
| The push deletes a remote branch | "this push deletes" | 1 | Yes, and not a delivery push |

So at most 7 of the 28 came from how a push was written, and 20 came from three commands neither
option changes.

Those 7 can no longer appear as prompts, whatever agents do. On 2026-12-23, inside the baseline
week, pull request 180 (commit `c6a9bece`) changed the unbalanced-heredoc answer from a prompt to
a refusal. From then on the same wording shows under the counter's hook refusals instead, and it
does not name a push. The delivery plan's "up to 7 prompts" therefore cannot be measured as a
drop in prompts; this plan records where those calls went and judges option A on push refusals.

Push refusals that week:

| Push refusal | Wording in the counter's output | Count |
| --- | --- | --- |
| A push behind a wrapper, subshell, substitution, script string, or alias | "it runs behind a wrapper" | 117 |
| A word the shell can turn into a push | "the shell can turn" | 14 |
| A script fed to an interpreter through a heredoc whose body mentions a push | "its body mentions a push" | 5 |
| Push refusals | | 136 |

The counter does not say which task a call belonged to, so 136 retries is an upper bound on what
the delivery change could remove.

### What the counter reports

The counter takes `--since` and `--until` (local calendar days, both inclusive), `--json`, and
`--root`. Its text report has the sections this plan reads:

| Section | What this plan takes from it |
| --- | --- |
| The `Prompts:` line | Total prompts, and the number of sessions that had at least one prompt. It is not the number of sessions run |
| "By outcome" | Allowed, rejected, aborted |
| "By day" | Prompts on each day, to show how busy the week was |
| "Bash by cause" | Ask rule, push guard, delete guard |
| "Bash by reason" | Each push guard prompt with the hook's reason |
| "Hook refusals by reason (no prompt)" | Refusals from every hook, not only the push guard. Only push refusals are compared with the 136; the unbalanced-heredoc refusals are recorded beside them |

It reads the Claude transcripts under the user's home folder, for every project, whatever folder
it runs from. The recount must therefore run on the machine the baseline was counted on; the
primary checkout is where the baseline ran, and it holds the merged copy of the script.

## Goals

- Both weeks' figures are recorded in this plan, in the same table shape, including the push
  refusals.
- The plan states whether the carried-over expectation held and whether option A's saving
  appeared, and if it did not, what to revisit.

## Non-goals

- Changing the delivery command, the push guard, or the counter.
- Counting prompts in Codex or OpenCode sessions; the counter reads Claude transcripts only.
- Fixes for harness deviations in the delivery command, which separate work is planning.

## Implementation plan

Run on or after 2027-01-05, in the primary checkout, on the machine that counted the baseline.

- [ ] Count the recount week and keep the whole output:

  ```sh
  node scripts/dev/count-permission-prompts.mjs --since 2026-12-29 --until 2027-01-04
  ```

- [ ] Count the baseline week again with the command under The baseline week. If its figures
      differ from the ones recorded there, record both and say so: transcripts from that week may
      have been removed since.
- [ ] Split the recount week's push guard prompts by reason into the five rows of the baseline
      table, matching on the wording column. Add a row for any push guard reason that matches
      none, and say whether it is about a push.
- [ ] Count the push refusals in both weeks' output, from the two runs above: the three baseline
      rows, matched on the wording column, plus a row for any other refusal whose reason names a
      push. Every such row counts toward the push refusal total, in both weeks. Leave out
      refusals that are not about a push.
- [ ] Count, in both weeks' output, the refusals worded "cannot tell which commands follow this
      heredoc", and record them beside the baseline's 7 prompts.
- [ ] Add a `## Results` section to this plan with the two weeks side by side: prompts, sessions
      with a prompt, outcomes, prompts by day, Bash by cause, the push guard split, the push refusals, and the
      unbalanced-heredoc prompts and refusals.
- [ ] Record the two answers under `## Results`, using Validation.

## Validation

`## Results` records two answers.

**1. Did the carried-over expectation hold?** The delivery plan expected no more push guard
prompts in the recount week than the 28 in the baseline week. Record held or not held. Because 21
of the 28 had nothing to do with a delivery push, this answer alone says little about option A;
when it does not hold, name the reasons that rose.

**2. Did option A's saving appear?** Read the one figure a delivery push can affect and that
both weeks count the same way: the push refusal total. The baseline is 136, from the three
reasons seen then. Two adjustments apply, independently:

- If the rerun of the baseline week counts fewer than 136 across those three reasons, transcripts
  have been removed. Keep 136 for those three, and say beside the answer that the recount week
  may be undercounted the same way.
- If the rerun found a push refusal with a fourth reason, add its count to the baseline, whatever
  the first adjustment did.

| Recount week's push refusals | Answer | What to do |
| --- | --- | --- |
| Lower than baseline | The saving appeared | Record it. Nothing to revisit |
| Equal to or higher than baseline | The saving did not appear | Record which push refusal reasons remain, since they show how agents still write pushes. Then propose, as new work, revisiting the delivery plan's Decisions, item 2: option B, where `delivery next` pushes through the push guard's decision |

The unbalanced-heredoc figures are recorded but decide nothing: the baseline's 7 prompts became
refusals through a different change, and whether those calls held a push is unknown.

A lower count in a week with little activity proves nothing. Beside answer 2, record the sessions
with a prompt for both weeks (30 in the baseline) and the recount week's "By day" figures, and say
plainly when the recount week was much quieter.

The measurement is done when `## Results` holds both weeks' figures and both answers.

## Risks

- **The weeks are not alike.** The recount week spans the New Year holiday, and 2026-12-29 is the
  merge day itself, so part of that day ran the old rule. The counter reports sessions that had a
  prompt, not sessions run, so it cannot correct for a quiet week; Validation asks for that to be
  said beside the answer.
- **The counts are upper bounds.** The counter cannot tie a call to a delivery task, so a change
  in either direction can come from other work.
- **One week is a small sample.** "The saving did not appear" is a reason to read the remaining
  reasons and propose option B for a decision, not proof that option A failed.

## Documentation impact

No reader-facing doc is affected: this plan records a measurement and changes no behavior. The
figures stay in this plan; the delivery plan is closed and is not edited.

## Open questions

- **How this plan ends.** It produces no code change, so no pull request will merge, and
  `/plan-close` expects one. This does not block the measurement.

  | Option | Result |
  | --- | --- |
  | Archive it with `/plan-archive` once `## Results` is saved (recommended) | The plan is kept as history, which the archived folder allows, and never reads as completed work |
  | Leave it in backlog with its results | No command to run, but a finished measurement keeps showing as waiting work |
