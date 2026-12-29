# When only the base moved

Step numbers here are those of the plan-review skill's workflow.

The base branch gained commits after review: `roborepo plans merge-readiness <plan> --json` fails
its "reviewed base implementation is current" check, or `roborepo plans approval <plan> --json`
reports `review.baseChangedPaths` while `review.baseMerged` is false. This holds after the human
approved, too. It also applies when a clean merge already landed but its evidence did not: the
approval or Result is fresh, the tip is past the approved or reviewed commit, and no
`### Verification` line names the tip or a later commit with a passing gate or green CI (a review
interrupted after the push, or a `/plan-close` refusal for that line). Step 1 then merges nothing;
run the rest. Bring the base in and renew the evidence without asking first:

1. Run `roborepo plans sync-base --base <base> --json` from the plan's worktree, and resolve any
   conflict as the skill's step 2 describes. When it reports `landed`, the pull request already
   merged: stop this path and follow the landed route in [resume-review.md](resume-review.md)
   instead, which also records the missing `### Verification` line.
2. Rerun the plan's own tests and the tests that cover the files the branch changes
   (`git diff <base>...HEAD --name-only`).
3. Run `roborepo plans approval <plan> --json` and follow the row for what the merge was:

   | Approval after the merge | What it means | Then |
   | --- | --- | --- |
   | `fresh` | Every merge was clean | When `overlapPaths` is non-empty, run a Validator pass scoped to those paths over the merged result, as in step 3, and fix its **fix** findings as in step 5. A fix is an authored commit, so it makes approval stale for the paths it touched. |
   | `stale`, with `authoredCommits` | A conflict was resolved by hand, or a fix was committed | Run a Validator pass scoped to every path in `authoredCommits[].paths` (`changedPaths` shows at most 20) and fix its **fix** findings. |
   | `stale`, `authoredCommits` empty | The approved commit left the branch's first-parent history (a reset or force-push), so the report is the full comparison | Review every path in `review.changedPaths` (or `git diff --name-only <approved commit> <tip>`) as in step 3, and fix its **fix** findings. |
   | `missing` or `not-approved` | The human has not approved yet; judge by `review.state` instead | `review` `fresh`: every merge was clean, so keep the Result and run the overlap pass as in the `fresh` row. `review` `stale`: run a Validator pass scoped to `review.changedPaths`, fix its **fix** findings, and record a new Result in step 5. |

4. Push the feature branch and wait for CI at the new head with `roborepo delivery ci --wait`, by the
   Watch CI procedure in
   [`../../plan-execute/references/handoff.md`](../../plan-execute/references/handoff.md). Once it is
   green, go on to the next step without waiting to be told.
5. Record a `### Verification` line with `roborepo plans save`, naming the sync, the tests rerun, and
   CI's result, each at the full tip commit. `/plan-close` refuses without it: after a clean merge it
   is the only evidence that the merged result passes. When the review is stale, also record a new
   `### Result` at the new commit and base commit.
6. Approval still `fresh`: ask the human nothing. The recorded approval and Result still describe
   every line someone wrote. Approval `stale`: ask the human to approve the new commit through step
   6, showing only what changed since their approval. For each authored merge that is the resolved
   hunks, `git diff <automatic merge tree> <merge commit>`, where the automatic tree is the first
   line of `git merge-tree --write-tree <first parent> <second parent>`, plus the choice made for
   each conflicted path that command lists after the tree:
   `git diff <first parent> <merge commit> -- <conflicted paths>`. A modify/delete resolution that
   kept Git's default tree shows nothing in the first diff, so the second is what shows it. For any
   other authored commit, show its own diff. When approval went stale because the approved commit
   left the branch, show the full comparison from the approved commit. Do not present the whole
   implementation again otherwise. An earlier approval stays
   as history; it does not carry over. Approval `missing` or `not-approved`: continue the review and
   ask for approval of the current tip through step 6, as for any first approval.

The only question this path can ask is that approval.
