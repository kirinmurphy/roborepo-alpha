# Final Report

Before writing the report, read `/plan-write`'s `references/completion-report.md`. It owns the shape
every plan command shares, the report command whose status line, next steps, and record the report
copies, the Terms section, the visual-evidence rule, the cold-reader check, and what to leave out.
Run the report command with `--command plan-execute`: it prints ✅ Ready for review once the plan is
in `review/`, whether this run submitted it or fixed review findings, and ⛔ while it stays active.
This command runs the checker agent before delivering. This file adds only what is specific to
`/plan-execute`.

The plan document already holds the Decision Log, every Validation Loop finding, and the
`## Not tested` entries; the report points there instead of repeating them.

## Contents

- Shape
- What changed
- Decisions worth knowing
- Exceptions
- Needs you
- Confirm or update
- Record

## Shape

The shared shape, with two sections of this command's own after What changed:

1. Status line
2. Plan summary
3. Terms (skip if familiar)
4. What changed
5. Decisions worth knowing
6. Exceptions (only when something did not pass)
7. Needs you
8. Confirm or update
9. Next step
10. Record

Each table cell stays a few words to one short sentence.

## What changed

The shared What changed section, as a table with one row per change a person would notice:

| Change | What you'll notice |
| --- | --- |
| Pre-push check | `git push` refuses broken doc links and whitespace errors in about 4 s |

## Decisions worth knowing

Only decisions that changed scope, departed from the plan's wording, traded one behavior for
another, or that the reviewer might reverse. Routine choices stay in the Decision Log. Describe each
in plain words; the reader has not seen the plan's wording.

| Decision | Why | Instead of |
| --- | --- | --- |
| Retry once on a timeout | A second failure is reported, not hidden | Retrying until success, as the plan said |

## Exceptions

Report only what did not pass. A clean run says nothing here: reaching `review/` without a pass-limit
entry below means the Validation Loop ended clean and the completion preflight passed.

| Check | Result | What it means |
| --- | --- | --- |
| Docs link check | ✗ fails on base too | Main is red until this merges |

Include, when they apply:

- failed, skipped, or not-run checks, with the exact command not run and why;
- a Validation Loop that ended at a pass limit, naming which (the soft limit of 8 or the hard
  ceiling of 12), with the last pass's fixes, which were not revalidated;
- a requirement the Validation Loop held, naming the passes that flagged it; its question goes under
  Needs you. When it kept the plan in `active/`, also say that reviewer feedback on the pull request
  was not handled and waits for the run that resumes after the answer;
- checks that fail on the base branch as well;
- issues outside this plan, from the Validator or the run, each proposed as separate work when it
  is worth doing;
- blocked objectives and what blocks them;
- paired skills skipped or unavailable, with the reason;
- `feature-verification` not applied to UI, server, API, CLI, or performance work, and why.

A ✓ belongs here only when it settles a doubt the reader would otherwise have, such as a fixed
flake that now passes repeatedly.

## Needs you

Only what must be settled before the next step, each as an action. Only open `## Not tested`
entries appear here, in two groups; an entry an agent cleared is in the plan with its evidence and
is not repeated.

- **Checks only you can make:** each person-only entry with its steps, the expected result, and
  its `Needs a person:` reason.
- **Commands to allow:** each `Blocked:` entry as the exact command a tool refused, the error, and
  what allowing it lets the agent check.

Open Questions appear here too, each with its options, what each leads to, and a recommendation;
this is the run's only question batch.

| Do | Why | How |
| --- | --- | --- |
| Check the dark theme on the Plans page | Judging contrast needs a person | Open `/plans`, switch theme; text stays readable |
| Allow the portal browser check | The sandbox refused the dev server's port | `roborepo browser run --serve "npm run portal"` |
| Push the branch | The automatic push was refused; CI has not run | `git push -u origin <branch>` |
| Merge main into the branch | `src/app.ts` conflicts on a choice outside the plan | `roborepo plans sync-base`, then resolve |

Include the push row only when the feature-branch push failed or was skipped; say whether the
session's permissions, a hook, or the remote refused it. Include a merge row only when the handoff's
base merge refused or left a conflict outside the plan's scope, and a pull request row only when
opening or updating it did not run. A pull request left in draft names the Mark ready condition it
failed, and CI fixes committed after the last Validator pass are listed, since only `/plan-review`'s
Validator covers them.

## Confirm or update

An open `## Post-merge checks` entry needs nothing from the reader before review. Give their number
once, as `Checks after the merge: <n>, run by /plan-close`.

Single-value defaults the run chose that the reviewer may want changed, as `Label: value`, such as
`Retry limit: 1`. A decision already under Decisions worth knowing is not repeated here; that table
keeps the trade-offs that need a reason. These items do not block review and are not counted in the
status line.

## Record

The report command's record lines, then one `Label: value` line for each of these the reader needs
and no other section shows:

- `Pull request:` its URL, draft or ready (with the Mark ready condition it failed), and CI's result
  at the head commit, or why there is none;
- `Review:` each line `roborepo delivery request-review` printed, or why no review was requested;
- `Pushed:` only when the feature branch was not pushed, with why;
- `Base:` only when the base was not merged, or was compared with a stale fetch, with why;
- `Server:` the URL running from the worktree, isolated state with why, or a failed start with its
  command and error; left out only when no server is running and none failed to start;
- docs that needed no update and why, or uncommitted work left in the worktree.
