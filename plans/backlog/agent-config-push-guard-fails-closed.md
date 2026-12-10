---
id: gcd5050y
next_action: Run /plan-promote on this plan to check it against current main and prepare it for implementation.
blocked_by: []
depends_on: []
related: ["1byrqfpb", "cngtkkqx", "git-exec-consolidation"]
reviewed_commit: 4518a2cc
worktree:
---

# Protected Branches Stay Guarded When Git Is Slow or Failing

## Summary

The push guard decides which agent shell commands may run, so that agents never push to, merge into,
or move a checkout off `main`. It learns which branch is involved by running Git. When one of those
Git reads fails or takes longer than 3 seconds, the guard reads the silence as "no protected branch
here" and lets the command through. On a loaded computer, that happens at random.

This plan makes a failed read stop the command instead, without adding prompts for ordinary commands.
It also closes a gap in the same file: words the shell fills in after `--` in `git push` are never
checked.

## Context

| Term | Meaning |
| --- | --- |
| Push guard | `globals/system/safeguards/push-guard.mjs`, run before each agent shell command. Claude, Codex, and the in-process bridge share it |
| Protected branch | `main`, `master`, `repo-plans`, the remote's default branch, and any name in `ROBOREPO_PROTECTED_BRANCHES` |
| `allow` / `ask` / `deny` / `defer` | The guard's answers: run without a prompt, prompt the person, refuse, or leave it to the harness's own rules. Where a harness cannot prompt, as on Codex, `ask` becomes `deny` |
| Failed read | A Git call that times out, is killed, or exits with an error that does not mean "nothing found" |
| `pre-push` hook | The Git hook agent shells run on a push. It sees the exact branches and refuses protected ones |

The `pre-push` hook backs up the guard for pushes only. Nothing backs up a branch move or a delete: no
Git hook can refuse a checkout, and none sees `rm`.

## Goals

- With a slow or failing Git, every push, merge, branch move, and delete that the guard would stop is
  still stopped.
- With a working Git, every answer stays the same, except for pushes with words the shell fills in.
- A command outside any repository gets the same answer as today, even when Git is slow.
- A momentary stall costs the agent a retry, not the person a prompt.

## Non-goals

- Checks inside the Git hooks, such as `globals/system/git-hooks/protected-branch.sh`.
- Moving the guard onto the shared Git runner that `git-exec-consolidation` covers. The guard is
  installed without the repository's modules, so it imports only Node built-ins.
- Pushes the guard cannot see at all, such as one inside a script file.

## Current state

Measured at `4518a2cc` by asking the guard for decisions with a fake `git` first on `PATH`.

### Failed reads

The `git()` helper returns an empty string on any failure. One failed read is enough to weaken an
answer:

| Command, on a protected branch | Working Git | One read fails | The read |
| --- | --- | --- | --- |
| `git push`, `git push origin HEAD` | deny | **allow** | Current branch |
| `git checkout -d side`, `git switch side` | deny | defer | Checkout folder, or current branch |
| `git merge side` | deny | defer | Checkout folder, or current branch |
| `rm f`, `git reset --hard` | ask | defer | Checkout folder, or current branch |
| The move, merge, and delete rows, on a default branch named `trunk` | deny or ask | defer | Remote's default branch |
| `git push origin side` with `remote.origin.push` set | ask | **allow** | `remote.origin.push` |
| `git push origin` with `push.default=matching` | ask | **allow** | `push.default` |

Creating a branch in the primary checkout (`git checkout -b x`) is denied through two separate reads,
so it needs both to fail. With every read slow, it gets `defer`.

Reads also add up. With a Git that sleeps 4 seconds, a bare `git push` waits through nine timeouts,
27 seconds, before it answers.

A second helper, `strictGit`, already tells "found nothing" from "failed". Only `localTransport`, the
check of a push's address and transport settings, uses it, and it asks when a read fails.

### When a Git error is normal

Git also exits non-zero in ordinary situations, so a non-zero exit alone cannot mean a failed read:

| Situation | Exit | Message |
| --- | --- | --- |
| Config key, ref, or branch not found; detached `HEAD` | 1 | none |
| `git remote get-url` for a name that is no remote | 2 | not used |
| `@{push}` with no upstream | 128 | `no upstream configured` |
| Outside a repository, an empty `.git`, or a leftover worktree folder | 128 | `not a git repository` |
| Bare repository, or inside `.git` | 128 | `must be run in a work tree` |
| Folder does not exist yet (`cd new && …`) | none | Node reports `ENOENT` |
| Repository owned by another user | 128 | `detected dubious ownership` |
| Broken `.git/config` | 128 | `bad config line` |

The last two are real failures: the repository exists and the guard cannot read its branch.

### Words the shell fills in

`classifyPush` stops checking words at `--`, and its check leaves out the `?` and `[` globs:

| Command | Today |
| --- | --- |
| `git push origin $B` | ask |
| `git push origin -- $B`, also with `{main,x}` or backticks | **allow** |
| `B=main; git push origin -- $B` | defer |
| `git push origin mai?`, `git push origin mai[n]` (becomes `main` when a file has that name) | **allow** |

The `pre-push` hook still refuses these when they reach a protected branch. The guard should not
approve a push whose destination it has not read.

## Proposed design

### One Git helper that cannot hide a failure

Merge `git()` and `strictGit()` into one `git()` that returns Git's output, returns an empty string
when Git found nothing, and throws a `GitReadFailure` otherwise. `decide()` catches that error in one
place and answers. No caller has to remember to handle it, and the first failed read ends the checks,
so one stalled Git costs 3 seconds instead of 27.

```mermaid
flowchart TD
  R[Guard runs a Git read] --> X{Result}
  X -->|exit 0| V[Use the output]
  X -->|exit that means nothing found| E[Use an empty string]
  X -->|folder missing, or Git says there is no repository or work tree| E
  X -->|timeout, kill, or any other error| I{Does the folder lie in a repository?}
  I -->|no| E
  I -->|yes| T{Did Git finish?}
  T -->|no: timeout or kill| D[deny: run it again]
  T -->|yes: exited with an error| A[ask, quoting Git's error]
```

- **Nothing found:** exit 1 by default. Three calls differ: `git remote get-url` uses 2, the `@{push}`
  read uses 128, and `git ls-remote --get-url` has no such exit.
- **Git's messages:** match only `not a git repository` and `must be run in a work tree`, with
  `LC_ALL=C` set for the call so that a translated Git does not change the result.
- **In a repository:** walk up from the real path of the folder, looking for a `.git` entry or a bare
  repository (`HEAD`, `objects`, and `refs` together). This reads files and needs no Git, so an `rm`
  in an ordinary folder stays unprompted while Git is stalled. When `GIT_DIR` is set, count the
  folder as in a repository.
- **Output:** keep `strictGit`'s handling, which removes only the final line break and allows 64 MB. A
  remote address can end in a space that matters.

### What a failed read answers

| Failure | Answer | Why |
| --- | --- | --- |
| Git timed out or was killed | deny, for every command kind | Usually passes by itself. The agent retries and nobody is prompted |
| Git exited with an unexpected error, or could not start | ask, for every command kind | A retry gives the same error. A deny would leave an agent unable to run even `rm` there |

The deny tells the agent to run the same command again, and to stop and tell the person if it fails
twice. The ask carries the `refusal` text that Codex's deny is worded from. Both name the failed
command kind, not only pushes, so they do not reuse the push-only wording in `ask()`.

`localTransport` drops its own failed-read branch. Its timeouts then deny instead of asking, so a push
gets the same answer whichever read stalled.

### Check every push word

Keep the `classifyPush` loop running after `--`, with a flag that stops it from reading later words as
options. Add `?` and `[` to the characters it treats as filled in by the shell. These pushes then ask,
as `git push origin $B` does today. Branch names cannot contain either character, so a plain push is
not affected.

### Alternatives considered

| Alternative | Why not |
| --- | --- |
| Return `null` on failure and check it in each caller | About 20 call sites, each able to repeat today's mistake |
| Always ask | Prompts the person whenever the computer is busy |
| Always deny | Blocks every delete in a repository whose config Git rejects, with no way to approve one |
| Raise the 3-second limit | Makes the gap rarer, not closed, and slows every stalled command |
| Read `.git/HEAD` directly instead of running Git | Config, includes, and remote defaults still need Git, so failures would still need handling |

## Implementation plan

- [ ] Add the fake-`git` cases under Validation to `scripts/test/protected-branch-push-check.mjs` and
      confirm they fail on the current guard
- [ ] Merge `git()` and `strictGit()` into one throwing helper, with the in-repository walk
- [ ] Set the "nothing found" exit for the `get-url`, `@{push}`, and `ls-remote` calls
- [ ] Catch `GitReadFailure` in `decide()` and return the deny or ask
- [ ] Remove the failed-read branch from `localTransport`
- [ ] Check push words after `--`, and the `?` and `[` globs
- [ ] Update the guard's header comment and the docs under Documentation impact

## Validation

Every case runs in `scripts/test/protected-branch-push-check.mjs`, in throwaway repositories, with a
fake `git` first on `PATH`.

| Fake Git | Cases | Expected |
| --- | --- | --- |
| Sleeps past the limit | Push, merge, branch move, new branch in the primary checkout, `rm`, and `git reset --hard`, on `main` | deny, naming the retry |
| Sleeps past the limit | `rm`, `git merge`, and `git checkout` outside a repository | defer, as today |
| Exits 128 with no message | The same commands on `main` | ask; deny on Codex |
| Fails only the Nth read, for every N | Each command in the Failed reads table, on `main` and on a default branch named `trunk` | Never `allow` or `defer` |
| Working Git | Leftover worktree folder, empty `.git`, bare repository, missing folder | Same answer as before the change |
| Working Git | Each command in the Words the shell fills in table | ask |
| Working Git | `git push origin -- topic`, also with `2>&1` | allow |

The sleeping fake makes each case cost the full 3 seconds. Keep those cases few, and use the
Nth-read fake, which fails at once, for coverage.

Done when these pass:

- `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard`, with no existing
  expectation changed
- `npm run check:prose`
- `roborepo doctor`
- CI on the pull request, which runs the full gate

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/claude-hooks.md`, Protected Branches | What happens when Git is slow or fails, for pushes, merges, branch moves, and deletes; that words after `--` and globs are checked |
| `docs/user/reference/codex-hooks.md` | That both answers are a deny on Codex, if the page does not already send the reader to Claude Hooks for it |
| `docs/internal/hooks-internals.md` | The rule that a failed Git read throws and is answered in one place |

## Risks

| Risk | Handling |
| --- | --- |
| On a busy computer, an agent's harmless command in a feature worktree is refused | The guard cannot know the branch. The deny asks for a retry and prompts nobody |
| A repository Git refuses to read now prompts for each delete | Intended: the guard cannot tell whether `main` is checked out. The ask quotes Git's error, which says what to fix |
| An exit 128 from `@{push}` hides a real failure | The guard falls back to the current branch, which it has read; the `pre-push` hook still checks the exact branch |
| Some ref spelling exits 128 where 1 is expected, adding a prompt | The existing suites run unchanged. Add a case for any spelling found |
| Many slow reads that each finish in time add up | The same as today. The bridge denies after 10 seconds; the command hooks set no limit of their own |

## Open questions

None.

## Decision Log

- 2026-12-10: A timeout denies and an unexpected Git error asks. Chosen while writing the plan, to keep
  prompts few without leaving an agent unable to work in a repository Git rejects.
- 2026-12-10: The `?` and `[` globs joined the scope. They are the same gap as the words after `--`, in
  the same check.
