---
id: lpe7b2m7
next_action: Approved; merge the pull request, then run /plan-close on this plan.
blocked_by: []
depends_on: []
related: [dgs0q94w]
reviewed_commit: 91609259b810b6d03ac23d5acd3923aa0930af73
worktree: git-protect-pull-request-workflows
case_study: skip
---

# Required CI Checks Come Only from Workflows That Use the Pull Request Event

## Summary

`roborepo protect` tells GitHub which CI checks must pass before a pull request can merge. It treats
any workflow file on the default branch as a sign that CI still exists, even one that only publishes
releases. A repo that removes its CI but keeps such a workflow therefore stays stuck: GitHub waits
for checks that nothing reports, and rerunning the command keeps them. This plan counts a workflow
only when its file names the `pull_request` event.

## Completion summary

Landed 2026-12-18 through pull request #169. `roborepo protect` now counts a workflow file only when it
names the `pull_request` event, so a leftover release workflow no longer keeps the checks of CI that
was removed. A quiet CI keeps its checks, and a failed read of GitHub still changes nothing. Files are
read by content hash, so a merge during the read cannot hide a live check. A hand-made ruleset is
called safe to delete only if it stays redundant after the next `roborepo protect`.

## Context

### Terms

| Term | Meaning |
| --- | --- |
| Required check | A CI job name GitHub requires to pass before a merge. GitHub waits for that exact name forever if nothing reports it |
| Workflow | A GitHub Actions file directly in `.github/workflows/`. Its `on` key names the events that start it, such as `push` or `pull_request` |
| Managed merge ruleset | `roborepo-main-merge`, the GitHub ruleset in which `roborepo protect` writes the required checks |
| Code scanning's default setup | GitHub's CodeQL scan turned on in repo settings. It has no workflow file |
| `gh` | The GitHub CLI, which RoboRepo uses for every GitHub call |
| `roborepo doctor` | RoboRepo's health check. It includes one line on branch protection |

`roborepo protect --check --json` reports these fields, which the tables below use:

| Field | Values |
| --- | --- |
| `state` | `protected`: GitHub matches the policy. `drifted`: a managed ruleset differs, and `roborepo protect` would rewrite it. `unavailable`: GitHub could not be read, so nothing is written |
| `checksSource` | Where the required checks came from. `pull-requests`: read from runs. `kept`: already in the managed merge ruleset. `none`: nothing is required |
| `checksReason` | Why they were not read from runs. `no-workflows`: no workflow counts. `no-runs`: no successful pull-request run has a passing job. `actions-off`: GitHub Actions is turned off |

### Current behavior

`readChecks` in `modules/forge/providers/github/protection.mjs` makes two client calls
(`modules/forge/providers/github/client.mjs`):

1. `workflowFiles` lists the `.yml` and `.yaml` files in the default branch's `.github/workflows/`.
2. `pullRequestCheckJobs` takes those paths, adds code scanning's default setup when it is active,
   and reads job names from each workflow's newest successful pull-request run.

`chooseRequiredChecks` then picks the list:

| Workflows that count | Job names found | Required checks |
| --- | --- | --- |
| None | Not read | None (`checksSource: none`, `checksReason: no-workflows`) |
| Some | Yes | Those names (`pull-requests`) |
| Some | No (`no-runs` or `actions-off`) | Those the managed merge ruleset already requires (`kept`), or none |

### The problem

Nothing in this flow asks whether a workflow can run on a pull request. Two cases go wrong. Both
were reproduced at 91609259 with the repo's fake `gh` (`scripts/test/lib/fake-gh.mjs`):

| Default branch | Result today | Right answer |
| --- | --- | --- |
| `ci.yml` removed; `release.yml`, which runs on pushes, remains | `protected`, `kept`, `no-runs`: the removed CI's checks stay, after each of two `protect` runs | Drop them |
| `ci.yml` remains but no longer runs on pull requests; an older successful pull-request run is still listed | `pull-requests`: the old run's job names are required | Require none |

Neither case heals by itself. `release.yml` will never have a pull-request run. In the second case,
once GitHub deletes the old run, `ci.yml` still counts, so its checks switch from `pull-requests` to
`kept` and stay. A person has to work around it, for example by merging with the admin bypass or
turning the merge ruleset off with `roborepo protect --skip main-merge`.

The completed plan "Required CI Checks Follow the Workflows on the Default Branch" (`dgs0q94w`) added
the default-branch check. Its Risks section covers a remaining workflow whose runs expired, which
heals at that workflow's next successful pull-request run. It does not cover one that never runs for
pull requests.

## Goals

- A workflow whose file does not name the `pull_request` event never keeps or supplies a required
  check.
- A quiet CI, whose workflow runs on pull requests but has no run to read, still keeps its checks.
- A file that cannot be read or understood never loosens the ruleset.

## Non-goals

- Evaluating branch, path, or type filters under `pull_request`. A filtered workflow still counts.
- Working out which removed workflow a kept check came from when another pull-request workflow
  remains. That case heals at the remaining workflow's next successful run.
- Workflows turned off in GitHub's settings whose file is still present. They keep their checks, as
  they do today.
- Running `protect` automatically.

## Proposed design

### The rule

A workflow file counts only when its text names the `pull_request` event. The test looks for the
whole word `pull_request` on any line that is not a comment line (one whose first non-blank
character is `#`).

GitHub starts a workflow only for events named in its file, so a file without the word cannot run for
that event. The opposite is not certain: a file can mention the word in a job condition only. That
error is the safe one, because the workflow then counts and its checks are treated as today.

| File contains | Counts? |
| --- | --- |
| `on: pull_request`, `on: [push, pull_request]`, or a `pull_request:` key | Yes |
| `on: push` and nothing else | No |
| `pull_request_target` only | No. It does run for pull requests, but job names are read only from `pull_request` runs today, so it supplies none. `_` is a word character, so the whole-word test does not match it |
| `# pull_request` on a comment line only | No |
| `on: push`, with `github.event_name == 'pull_request'` in a job | Yes, although the event never starts it (see Risks) |

A comment after other text on a line is not stripped. Telling it from a `#` inside a quoted value
needs a YAML parser, and a wrong guess there could drop a real check.

### The flow

```mermaid
flowchart TD
  L[List the workflow files on the default branch] -- each file --> T{Names pull_request<br/>outside comment lines?}
  T -- no --> X[Ignore it]
  T -- yes --> C[It counts]
  T -- text missing or 404 --> C
  T -- any other read error --> U[Report unavailable,<br/>write nothing]
  C -- passed to --> P[pullRequestCheckJobs and<br/>chooseRequiredChecks, unchanged]
```

### Where it goes

| Place | Change |
| --- | --- |
| `client.mjs` | `workflowFiles` returns each file's `path` and content `sha`. New method `workflowText(context, repo, sha)`: reads `repos/<repo>/git/blobs/<sha>` and decodes its base64 `content`. Returns `null` on a 404 or when GitHub sends no content. Any other failure throws `GitHubError` |
| `protection.mjs` | `readChecks` lists the files, reads each one in turn, and passes on only those that count. A small pure function, `namesPullRequestEvent(text)`, beside it holds the rule. A file with no text (`null`) counts without calling it |
| `pullRequestCheckJobs`, `chooseRequiredChecks` | Logic unchanged. They receive a shorter list. Their comments are updated to say which workflows count |

Filtering before the run read fixes both cases with one rule. It also covers a repo with Actions
turned off, because that path uses the same list.

### Cost

Each workflow file costs one small read, one at a time like the run reads. A file that does not count
saves the run read it costs today. This repo has one workflow file, so it gains one request per read
of the protection status.

The status has three readers, and none needs a code change: `roborepo protect` (which reads it again
after writing), the portal panel, and the check that the agent's GitHub bot cannot merge unreviewed
work (`readRepoAgentAccess` in `modules/forge/agent-identity.mjs`). Doctor runs the first and the
last, so it pays the cost twice. For a repo this rule newly catches, the first two report `drifted` and
the bot check reports a problem, until someone runs `roborepo protect`.

### Report wording

`checksReason` keeps its values, so the JSON contract does not change. `no-workflows` now means that
no workflow counts, which is wider than "the folder is empty". `requiredChecksLine`
(`scripts/cli/protect.mjs`) and `requiredChecksText` (`portal/shared/protection-panel.js`) stay
identical:

| Case | New line |
| --- | --- |
| `none`, `no-workflows` | `Required CI checks: none. No workflow on the default branch uses the pull_request event and code scanning's default setup is off, so the RoboRepo policy requires no CI checks.` |
| `kept` | `… (kept from roborepo-main-merge: pull-request workflows or code scanning remain, but <reason>).` The reasons stay `none has a successful pull-request run with a passing job to read job names from` and `GitHub Actions is turned off for this repo` |

## Alternatives considered

| Approach | Why not |
| --- | --- |
| Parse the `on` key as YAML | More exact for a file that mentions `pull_request` only in a condition. The package has no runtime dependencies, so it needs a new one or a hand-written parser, and that case is already safe |
| Search only the text of the top-level `on` block, found by line | It closes the job-condition gap without a parser. A mistake in finding the block could hide a real `pull_request` and drop a live check, while the gap it closes only leaves things as they are today |
| Ask GitHub for a workflow's triggers | GitHub's REST workflow object has no trigger field (checked in its docs, 2026-12-15) |
| Treat "never had a pull-request run" as "cannot run on pull requests" | GitHub deletes old runs, so a quiet CI would look the same and lose its checks |
| Apply the rule only when existing checks would be kept | Fewer reads, but the second case stays broken |
| Add a flag that drops the kept checks | A person has to notice the problem and know the flag, and the second case would come back on the next run |

## Implementation plan

- [x] Add `workflowText` to `githubClient` in `client.mjs`.
- [x] Add `namesPullRequestEvent` to `protection.mjs` and filter the listed files with it in
      `readChecks`.
- [x] Update the comments on `readChecks`, `chooseRequiredChecks`, and `pullRequestCheckJobs` to say
      that a workflow file counts only when it names `pull_request`.
- [x] Change the two report lines in `requiredChecksLine` and `requiredChecksText`.
- [x] Extend `scripts/test/lib/fake-gh.mjs`: serve `git/blobs/<sha>` from a new
      optional `workflowTexts` state. The state maps a path to its text
      (default `on: pull_request`); `null` answers 404 and an empty string answers with empty
      `content`. Add a `workflow-text-error` failure that answers 502. Document both in its header
      comment.
- [x] Add the tests under Validation, and update the existing assertions on the old wording in
      `protect-check.mjs` and `branch-protection.spec.mjs`.
- [x] Update the docs under Documentation impact.

## Validation

`scripts/test/protect-check.mjs`, against the fake `gh`, with a managed merge ruleset that requires
checks unless stated:

- Only a push-only `release.yml` remains: `drifted`, `none`, `no-workflows`, and `protect` rewrites
  `roborepo-main-merge` without the status rule. This case fails before the change.
- `ci.yml` is push-only and has an older successful pull-request run: that run's job names are not
  required. This case fails before the change.
- The same push-only `ci.yml` with no run left: `drifted`, `none`, `no-workflows`. This case fails
  before the change.
- A push-only workflow beside a quiet pull-request workflow: `kept`, `no-runs`, nothing written.
- Actions turned off with only a push-only workflow: `none`, `no-workflows`.
- Each row of the rule's table gives the stated answer, including all three `on` forms.
- One listing of the default branch is read, then each file by the content hash that listing gave.
- A hand-made ruleset whose checks the managed merge ruleset is about to drop is not called safe to
  delete, before or after `protect` drops them.
- A file that answers 404 or has no content counts, so the checks are kept and nothing is written.
- A file read that answers 502: `unavailable`, nothing written.
- Code scanning's default setup with only a push-only workflow file still counts.

Then run:

| Command | Why |
| --- | --- |
| `node scripts/test/protect-check.mjs` | The cases above |
| `node scripts/test/portal-ui/run.mjs branch-protection.spec.mjs` | Asserts the new wording in the portal |
| `node scripts/test/doctor-protection-check.mjs` | Doctor reads the same report |
| `node scripts/test/repository-agent-identity-check.mjs` and `node scripts/test/github-identity-status-check.mjs` | The bot check reads the same report through the same fake `gh` |
| `npm run check:prose` | The docs change |
| `bash scripts/doctor.sh --quiet` | The repo's health check. Run it from the worktree: the installed `roborepo` may point at another checkout |

Live read, no writes: `node scripts/cli/main.mjs protect --check --json` from the worktree reports this
repo as `protected` with `checksSource: pull-requests`. Its `ci.yml` runs on both pushes and pull
requests.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/roborepo-cli.md#branch-protection` | In the paragraph starting "The required CI checks are", say that a workflow file counts only when it names `pull_request`, and that a check from CI that runs only on `push` or `pull_request_target` belongs in a hand-made ruleset, because `roborepo protect` drops it from `roborepo-main-merge`. In the table, change "The default branch has workflows, but no such run" and "The default branch has no workflow files" to speak of workflows that count |
| `docs/internal/testing.md` (branch protection checks) | Correct "a workflow counts only while its file is on the default branch" and "with no workflow files" to the new rule. Add the fake's `workflowTexts` state and `workflow-text-error` failure |
| `docs/internal/cli-internals.md` (GitHub provider row) | Mention the workflow text read in `client.mjs` |

## Risks

- **A file that still mentions `pull_request`.** Someone can remove the trigger but leave a job
  condition such as `if: github.event_name != 'pull_request'`, or a comment after other text. That
  workflow still counts, so its old checks stay, as they do today. Removing the leftover mention
  fixes it.
- **CI that runs only on `push` or `pull_request_target`.** Both can report checks on a pull request.
  If `roborepo-main-merge` requires such a workflow's names, because it once used `pull_request` or
  because someone added them to that ruleset by hand, `protect` keeps them today and will now drop
  them. The status reads `drifted` first, so the change shows before anyone applies it. This matches
  how names are read today: only `pull_request` runs supply them. Someone who wants that gate adds it
  in a hand-made ruleset, which `protect` never edits.
- **More requests in doctor.** Doctor allows 8 seconds for each GitHub call, not for the whole read,
  so a repo with many workflow files makes it slower. The reads are small, and
  `doctor-protection-check.mjs` does not measure this.

## Open questions

None.

## Decision Log

- **Split lines on a lone carriage return too.** Alternatives: split on `\n` only. The YAML spec
  treats a lone carriage return as a line break, so splitting on `\n` alone could read a whole file
  as one comment line and drop live checks. Splitting on both errs toward keeping them.
- **Read each file by its content hash, not by branch name.** Alternatives: `contents/<path>?ref=main`
  for each file, as first designed, or pinning those reads to a commit. A merge between two reads by
  branch name could move the trigger from a file not yet read to one already read, and drop live
  checks. The folder listing already carries each hash, so this costs no request, and no path needs
  encoding.
- **"Safe to delete" also looks at what `protect` is about to write.** Alternative: leave it judged
  against the current managed ruleset only. The docs send push-only CI to a hand-made ruleset, and the
  old advice called that ruleset safe to delete just before `protect` dropped the managed copy.
- **User decision: the protection tests ignore the shell's `gh` sign-in, in this branch.** The fake
  `gh` honors an exported token, so the doctor and portal protection tests failed in agent shells.
  Alternative: a separate branch. Tests only; no shipped code changes.

## Not tested

None known.

## Review

### Findings

- [x] Three comments said dropped checks could never report again, untrue for CI that runs only on `push` or `pull_request_target` — fixed (8cc4377b)

### Verification

- Validation: clean on pass 2 at 8cc4377b, and again on pass 3 at 40ec3e68 after later changes (fresh-context subagents)
- The plan's Validation commands all pass, both with a dummy `gh` token exported and with none.
- Live read of this repo, after the switch to reading files by hash: `protected`, `checksSource: pull-requests`
- Review: a fresh-context Validator pass at 40ec3e68 found no blocking or actionable findings.
- Merged main (b622a863) without conflicts as 0c747094e76a196272889ab1c0e3031c4bfd2599; no files overlap. The plan's Validation commands pass there, and so does CI: ubuntu, macos, and windows-installer.
- The user approved on 2026-12-18 in the /plan-review session: "Approve 0c747094"

### Result
- Status: complete
- Reviewed implementation commit: 0c747094e76a196272889ab1c0e3031c4bfd2599
- Base commit: b622a8630f7075de30f8a183f079ff8ab190673a

### Approval
- Decision: approved
- Reviewed implementation commit: 0c747094e76a196272889ab1c0e3031c4bfd2599
- Confirmed by: human

## Verification

- Absorbing commit: 7033bbf3b732ba29e83809bf4ee87d265c107bbf
- Approved commit: 0c747094e76a196272889ab1c0e3031c4bfd2599, approval fresh at close. The merged tree is identical to it.
- CI on the absorbing commit (run 50366293191), 2026-12-18: check (ubuntu-latest), check (macos-latest), and windows-installer passed.
- Run on merged `main`, 2026-12-18: `protect-check.mjs`, `doctor-protection-check.mjs`, `repository-agent-identity-check.mjs`, and `github-identity-status-check.mjs` exit 0; portal `branch-protection.spec.mjs` 10/10; `npm run check:prose` 5/5; `bash scripts/doctor.sh --quiet` 105 checks.
- Live read-only `protect --check --json` on this repo with the merged code: `protected`, `checksSource: pull-requests`, requiring the three CI jobs above.
- Docs checked against the landed code: `docs/user/reference/roborepo-cli.md`, `docs/internal/testing.md`, `docs/internal/cli-internals.md`. No drift found.
- Closing review of the landed change against the goals, validation list, and documentation impact: no blocking or actionable findings.
- Tested only against the fake `gh`, not a real GitHub repo: `protect` dropping the checks of a repo left with no pull-request workflow.
