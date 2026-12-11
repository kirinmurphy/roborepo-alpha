---
id: gcd5050y
next_action: Run /plan-review on this plan; CI is green on all three runners and the pull request is ready for review.
blocked_by: []
depends_on: []
related: ["1byrqfpb", "cngtkkqx", "git-exec-consolidation", "8tmvbh4c", "gdmeoy8y"]
reviewed_commit: 4518a2cc
worktree: push-guard-fails-closed
---

# Protected Branches Stay Guarded When Git Is Slow or Failing

## Summary

The push guard decides which agent shell commands may run, so that agents never push to, merge into,
or move a checkout off `main`. It learns which branch is involved by running Git. When one of those
Git reads fails or takes longer than 3 seconds, the guard reads the silence as "no protected branch
here" and lets the command through. On a loaded computer, that happens at random.

This plan makes a failed read stop the command instead, without adding prompts for ordinary commands.
It also closes two gaps in how the same file reads a `git push`: some words that the shell fills in are
never checked, such as a variable after `--`, and a shortened option, such as `--al` for `--all`, is not
recognized.

## Context

| Term | Meaning |
| --- | --- |
| Push guard | `globals/system/safeguards/push-guard.mjs`, run before each agent shell command. Claude, Codex, and the in-process bridge share it |
| Protected branch | `main`, `master`, `repo-plans`, the remote's default branch, and any name in `ROBOREPO_PROTECTED_BRANCHES` |
| `allow` / `ask` / `deny` / `defer` | The guard's answers: run without a prompt, prompt the person, refuse, or leave it to the harness's own rules. Where a harness cannot prompt, as on Codex, `ask` becomes `deny` |
| Failed read | A Git call that times out, is killed, or exits with an error that does not mean "nothing found" |
| `pre-push` hook | The Git hook agent shells run on a push. It sees the exact branches and refuses protected ones |

Git hooks back up the guard for pushes, merge commits, and rebases. Nothing backs up a branch move, a
delete, or a fast-forward: no Git hook can refuse a checkout, and none sees `rm`.

## Goals

- With a slow or failing Git, every push, merge, branch move, and delete that the guard would stop is
  still stopped.
- With a working Git, every answer stays the same, with five exceptions: a push with words the shell
  fills in asks, a shortened push option gets the answer of the full one, a push to a local path from
  outside any repository is denied instead of asked, a word Git reads as an option's value is no
  longer judged as an option (`git push -o --force origin topic` sends the push option `--force`, so it
  is allowed instead of denied), and a redirect target, which Git never receives, is no longer judged
  as a push word (`git push origin topic 2> -f` writes to a file named `-f` and forces nothing, so it
  is left to the harness's rules instead of denied).
- A delete, merge, or branch move outside any repository stays unprompted, even when Git is slow.
- A failed read never softens a deny that needed no Git read.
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
answer. Unless a row says otherwise, the checkout is on `main`:

| Command | Working Git | One read fails | The read |
| --- | --- | --- | --- |
| `git push`, `git push origin HEAD` | deny | **allow** | Current branch |
| `git checkout -d side`, `git switch side` | deny | defer | Checkout folder, or current branch |
| `git merge side` | deny | defer | Checkout folder, or current branch |
| `rm f`, `git reset --hard` | ask | defer | Checkout folder, or current branch |
| The move, merge, and delete rows, on a default branch named `trunk` | deny or ask | defer | Remote's default branch |
| `git push origin side` with `remote.origin.push` set | ask | **allow** | `remote.origin.push` |
| `git push origin` with `push.default=matching` | ask | **allow** | `push.default` |
| `git push` from `side`, which tracks `origin/main`, with `push.default=upstream` | deny | **allow** | `@{push}`, the push destination |
| `git checkout -b x` in the primary checkout, on a feature branch | deny | defer | Git folder |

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
| Default branch of a remote that is a URL, a path, or `.` (a branch tracking a local branch) | 128 | `No such ref` |
| Outside a repository, an empty `.git`, or a leftover worktree folder | 128 | `not a git repository` |
| Bare repository, or inside `.git` | 128 | `must be run in a work tree` |
| Bare repository with `safe.bareRepository=explicit` | 128 | `cannot use bare repository` |
| Folder does not exist yet (`cd new && …`) | none | Node reports `ENOENT` |
| Repository owned by another user | 128 | `detected dubious ownership` |
| Broken `.git/config` | 128 | `bad config line` |

The last two are real failures: the repository exists and the guard cannot read its branch.

### Words the shell fills in

`classifyPush` stops checking words at `--`, skips the value after an option such as `-o`, and leaves
out globs other than a `*` in a refspec:

| Command | Today |
| --- | --- |
| `git push origin $B` | ask |
| `git push origin -- $B`, also with `{main,x}` or backticks | **allow** |
| `B=main; git push origin -- $B` | defer |
| `git push origin mai?`, `git push origin mai[n]` (becomes `main` when a file has that name) | **allow** |
| `git push -o $X origin topic` | **allow** |
| `git push -o {a,--no-verify,origin,main}`, from a feature branch | **allow** |
| `git push origin topic --no-verif?` (becomes `--no-verify` when a file has that name) | **allow** |

The `pre-push` hook still refuses most of these when they reach a protected branch. **The last three rows
can add `--no-verify`, which skips that hook, so such a push can reach `main` with no local check left.**
In a throwaway repository whose `pre-push` hook always refuses, the brace form pushed `main`.

### Shortened options

Git accepts any unambiguous start of a long option. The guard does so only for `--receive-pack` and
`--exec`; it compares the others with their full spelling:

| Command, from a feature branch | Full spelling | Shortened, today |
| --- | --- | --- |
| `git push --al origin`, `--branche`, `--mirr` | ask | **allow** |
| `git push --no-verif origin topic` | ask | **allow** |
| `git push --no-verif --al origin` | ask | **allow** |
| `git push --force-w origin topic` | deny | **allow** |
| `git push --del origin topic`, `git push -qd origin topic` | ask | **allow** |

**The third row needs no shell expansion and pushes every branch, `main` included, past the `pre-push`
hook.** It moved `main` in a throwaway repository whose `pre-push` hook always refuses.

## Proposed design

### One Git helper that cannot hide a failure

Merge `git()` and `strictGit()` into one `git()` that returns Git's output, returns an empty string
when Git found nothing, and throws a `GitReadFailure` otherwise. A caller that forgets about failure
then stops the command instead of passing it.

```mermaid
flowchart TD
  R[Guard runs a Git read] --> X{Result}
  X -->|exit 0| V[Use the output]
  X -->|exit or message that means nothing found| E[Use an empty string]
  X -->|folder does not exist| E
  X -->|anything else| I{Does the folder lie in a repository?}
  I -->|no| E
  I -->|yes| T{Did Git finish?}
  T -->|no: timed out or killed| D[deny: run it again]
  T -->|yes, or it never started| A[ask, quoting the error]
```

- **Exits that mean nothing found:** exit 1 by default, 2 for `git remote get-url`, and none for
  `git ls-remote --get-url`.
- **Messages that mean nothing found:** `not a git repository`, `must be run in a work tree`,
  `cannot use bare repository`, and `No such ref`. Set `LC_ALL=C` for the call, so that a translated
  Git does not change the result.
- **Missing folder:** check that the folder exists. Node reports `ENOENT` for a missing `git` program
  too, and that is a failure.
- **In a repository:** walk up from the real path of the folder, looking for a `.git` entry or a bare
  repository (`HEAD`, `objects`, and `refs` together). This reads files and needs no Git, so an `rm`
  in an ordinary folder stays unprompted while Git is stalled. When `GIT_DIR` is set, count the
  folder as in a repository.
- **Timed out or killed:** `ETIMEDOUT`, or a signal. Output past the buffer (`ENOBUFS`) also arrives
  with a signal, but a retry cannot fix it, so it asks.
- **Output:** keep `strictGit`'s handling, which removes only the final line break and allows 64 MB. A
  remote address can end in a space that matters.

Replace the `@{push}` read with `git for-each-ref --format='%(push:short)' refs/heads/<branch>`, skipped
on a detached `HEAD`. It gives the same destination and exits 0 when there is none, so a failure there
is no longer mistaken for "no upstream".

### What a failed read answers

| Failure | Answer | Why |
| --- | --- | --- |
| Git timed out or was killed | deny, for every command kind | Usually passes by itself. The agent retries and nobody is prompted |
| Git exited with an unexpected error, or could not start | ask, for every command kind | A retry gives the same error. A deny would leave an agent unable to run even `rm` there |

The deny tells the agent to run the same command again, and to stop and tell the person if it fails
twice. The ask carries the `refusal` text that Codex's deny is worded from.

### Where the failure is caught

Catch `GitReadFailure` where each simple command is judged: around the `classifyPush` call in
`classifyCommand`, and around the Git reads in `judgeCommand`. Each place knows the command, so the
answer can name it, and joins its answer to the rest through `stricter()`.

- **Denies elsewhere in the command survive.** In `rm f; gh pr merge 5`, the merge is still denied, so a
  person is never asked to approve it as part of a Git error.
- **Denies that need no read survive.** When a push's reads fail, `classifyPush` still denies a refspec
  that names `main`, `master`, `repo-plans`, or a `ROBOREPO_PROTECTED_BRANCHES` name.
- **One stall costs 3 seconds, not 27.** After a timeout or kill, `git()` throws the same failure for the
  rest of the decision without running Git. `decide()` clears it, as it clears the other caches. Error
  exits are not remembered: in `rm <broken repo>/f; git merge side`, the merge into a healthy `main` is
  still read and denied.

`localTransport` drops its own failed-read branch. Its timeouts then deny instead of asking, so a push
gets the same answer whichever read stalled.

### Check every push word

| Change to the `classifyPush` loop | Effect |
| --- | --- |
| Keep checking after `--`, with a flag that stops later words from being read as options | `-- $B` asks, as `$B` does today |
| Check the value after `-o`, `--push-option`, `--receive-pack`, `--exec`, and `--repo` for `$`, backticks, and braces | `-o $X` asks |
| Treat `?` and `[` as filled in by the shell in the remote and refspec words | `mai?` asks |
| Treat `*`, `?`, and `[` as filled in by the shell in an option word, before any `=` | `--no-verif?` asks; `--push-option="title=[WIP]"` does not |

One form stays unchecked: a glob as a separate option value, such as `-o *`. The guard's word list does not
record quotes around a glob, so it cannot tell that from a quoted title. It matters only when the folder
holds files named like a branch, which the `pre-push` hook still refuses when protected, or like a push
option.

### Read a shortened option as the full one

Before `classifyPush` checks anything, turn each long option before `--` into its full name when it is
the start of one the guard acts on: `--all`, `--branches`, `--mirror`, `--no-verify`, `--force`,
`--force-with-lease`, `--delete`, `--repo`, `--push-option`, `--receive-pack`, and `--exec`. Keep any
`=value`. Every later check then sees one spelling, and the separate prefix rule in
`namesTransportProgram` is no longer needed. A start that fits several options, such as `--re`, still asks.

Git rejects an ambiguous start, such as `--re`, so treating one as a guarded option blocks nothing that
would have run. Options that only share a few letters, such as `--follow-tags`, are not affected.

Count `-d` inside a bundle of short options (`-qd`) as a delete, up to an `o`, whose value is the rest of
the bundle. `isForceOption` already reads `-f` that way.

### Alternatives considered

| Alternative | Why not |
| --- | --- |
| Return `null` on failure and check it in each caller | About 20 call sites, each able to repeat today's mistake |
| Catch the failure once, in `decide()` | Drops the denies found elsewhere in the command, so a Git error prompt could approve a merge |
| Always ask | Prompts the person whenever the computer is busy |
| Always deny | Blocks every delete in a repository whose config Git rejects, with no way to approve one |
| Raise the 3-second limit | Makes the gap rarer, not closed, and slows every stalled command |
| Read `.git/HEAD` directly instead of running Git | Config, includes, and remote defaults still need Git, so failures would still need handling |

## Implementation plan

- [x] Add the cases under Validation to `scripts/test/protected-branch-push-git-failure-check.mjs` (see Decision Log), and confirm that
      those whose answer changes fail on the current guard
- [x] Merge `git()` and `strictGit()` into one throwing helper, with the in-repository walk
- [x] Set the "nothing found" exits for the `get-url` and `ls-remote` calls, and replace the `@{push}` read
- [x] Catch `GitReadFailure` in `classifyCommand` and `judgeCommand`, and keep the denies that need no read
- [x] Remember a timeout or kill, but not an error exit, for the rest of the decision
- [x] Remove the failed-read branch from `localTransport`
- [x] Check push words after `--`, option values, and globs in the remote, refspec, and option words
- [x] Read shortened long options as the full ones, and `-d` inside a short bundle as a delete
- [x] Update the guard's header comment and the docs under Documentation impact

## Validation

Every case runs in `scripts/test/protected-branch-push-check.mjs`, in throwaway repositories. Cases with
a slow or failing Git put a fake `git` first on `PATH`.

| Fake Git | Cases | Expected |
| --- | --- | --- |
| Sleeps past the limit | Push, merge, branch move, new branch in the primary checkout, `rm`, and `git reset --hard`, on `main` | deny, naming the retry |
| Sleeps past the limit | `rm`, `git merge`, and `git checkout` outside a repository | defer, as today |
| Exits 128 with no message | The same commands on `main` | ask; deny on Codex |
| Exits 128 with no message | `git push origin main`, `rm f; gh pr merge 5`, and a plain push followed by a force push | deny |
| Fails only the Nth read, for every N | Each command and setup in the Failed reads table | Never `allow` or `defer` |
| Missing from `PATH` | `rm f` on `main` | ask |
| Working Git, one repository with a broken config | `rm <broken repo>/f; git merge side`, also with `git switch side`, on a healthy `main` | deny, as today |
| Prints more than the buffer holds | A push whose config listing overflows | ask |
| Working Git | Leftover worktree folder, empty `.git`, bare repository, missing folder | Same answer as before the change, except a push to a local path from a folder with an empty `.git`, which is denied |
| Working Git | `rm`, `git merge`, `git switch`, and `git push` on a feature branch that tracks a local branch, and on one whose remote is a URL | Same answer as before the change |
| Working Git | `git push <URL> main` | deny, as today |
| Working Git | Each command in the Words the shell fills in table | ask |
| Working Git | Each command in the Shortened options table | The answer in its Full spelling column |
| Working Git | `git push --follow-tags origin topic`, `git push --set-up origin topic` | allow, as today |
| Working Git | `git push origin -- topic`, also with `2>&1`; a push option whose value holds `[` or `?` | allow |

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
| `docs/user/reference/claude-hooks.md`, Protected Branches | What happens when Git is slow or fails, for pushes, merges, branch moves, and deletes; which push words are checked for shell expansion, and that a glob as a separate option value is not; that a shortened option is read as the full one |
| `docs/user/reference/codex-hooks.md`, Protected-branch push row | That a command whose Git read failed is denied |
| `docs/internal/hooks-internals.md` | The rule that a failed Git read throws, and where it becomes an answer |

## Related plans

None blocks this one. Two open pull requests edit `push-guard.mjs`, in functions this plan does not
change; whichever lands later merges the other.

| Plan | State | Effect here |
| --- | --- | --- |
| OpenCode Joins the Supported Harnesses with Its Safeguards Intact (`8tmvbh4c`) | active, not merged | OpenCode will run the same guard through the bridge, with a 10-second limit, and turns every ask into a deny, as Codex does. Both answers for a failed read work there unchanged |
| Checks That Run After a Plan Merges (`gdmeoy8y`) | in review, not merged | Changes only the check on `roborepo update` |
| Move Repeated Agent Steps into Commands (`1byrqfpb`) | merged, not closed | Its guard changes are part of the current state above |
| Safeguards Run on Every Harness (`cngtkkqx`) | completed | Moved the guard into the one shared file this plan edits |
| Git Exec Consolidation (`git-exec-consolidation`) | backlog | Does not cover the guard; see Non-goals |

## Risks

| Risk | Handling |
| --- | --- |
| On a busy computer, an agent's harmless command in a feature worktree is refused | The guard cannot know the branch. The deny asks for a retry and prompts nobody |
| A repository Git refuses to read now prompts for each delete | Intended: the guard cannot tell whether `main` is checked out. The ask quotes Git's error, which says what to fix |
| Some ref spelling exits 128 where 1 is expected, adding a prompt | About 50 checkout targets and 11 odd branch names were tried, and none did. Add a case for any found later |
| Many slow reads that each finish in time add up | The same as today. The bridge and Codex's push approval hook both deny after 10 seconds |

## Open questions

None.

## Decision Log

- 2026-12-10: A timeout denies and an unexpected Git error asks. Chosen while writing the plan, to keep
  prompts few without leaving an agent unable to work in a repository Git rejects.
- 2026-12-10: Globs and option values joined the scope. They are the same gap as the
  words after `--`, in the same check.
- 2026-12-10: Shortened options joined the scope while preparing the plan. `git push --no-verif --al origin`
  runs without a prompt and reaches `main`, and the fix is in the same check. Only shortened spellings of
  options that already ask or deny change, so ordinary pushes gain no prompt.
- 2026-12-10: The new cases live in their own check, `scripts/test/protected-branch-push-git-failure-check.mjs`,
  not in `protected-branch-push-check.mjs`. Alternatives: append them to that file, or a new file. The existing
  file is about 1,660 lines and takes about five minutes; the new one needs its own fixtures (a fake `git`,
  odd folders) and runs in under a minute on its own. Both match the `protected-branch-push` filter, and the
  new one is in the `ci` group beside the old.
- 2026-12-10: A start of an option that fits several guarded options (`--re`, `--forc`) asks, even when two of
  them would deny (`--force`, `--force-with-lease`). Alternatives: deny when every fit denies. Git rejects an
  ambiguous start, so the command cannot run either way; asking keeps one simple rule.
- 2026-12-10: A failed read inside `classifyPush` keeps a deny only for a refspec naming a fixed protected
  name (main, master, repo-plans, `ROBOREPO_PROTECTED_BRANCHES`); with a working Git, the same refspec under
  `remote.<name>.push` still asks, as before. Alternatives: check fixed names before any read, which would
  turn that ask into a deny with a working Git, against the goal that working-Git answers stay the same.
- 2026-12-10 (user decision): A Git read that times out inside a repository runs once more before the
  guard denies, so a momentary stall passes with no deny and the agent need not rerun the command. A
  second timeout still denies with the retry message. Cost: a stall takes about 6 seconds instead of 3.
  Alternative: deny on the first timeout and rely on the agent rerunning the command, as first built.
- 2026-12-11 (review): The guard reads push options as Git does, one word at a time: an option's value
  (`-o --force`, `-qo -f`, `--push-option --all`) is no option, a bundle's first `o` takes the rest of
  the bundle, and unquoted redirects and their targets are dropped first (a quoted `'<'` is a word Git
  receives). Some working-Git answers soften: to allow where Git sends the word as a push option, and
  to defer where the word is a redirect target Git never receives. Alternative: keep judging every
  word as an option, which would leave the value tracking that shortened options need inconsistent
  with Git's.

## Not tested

- [x] A repository owned by another user asks for a delete on its main branch, quoting Git's
      `detected dubious ownership` error. — Verified by agent 2026-12-11 at f8937167:
      `node scripts/test/protected-branch-push-git-failure-check.mjs`, whose new case sets Git's
      `GIT_TEST_ASSUME_DIFFERENT_OWNER=1` (the real exit-128 ownership error, no root needed) and runs
      `rm <repo on main>/x` → ask, reason quotes "detected dubious ownership"; passed.

## Review

### Findings
- [x] User request: retry a timed-out Git read once before denying — fixed (7e398e6e), not yet
  revalidated; a stall-once case proves it (fails with the retry off)
- [x] Review pass 1 (blocking): a `--` given as `-o`'s value was taken as the end of push options, so
  `git push -o -- --no-verif --al origin` pushed every branch past the pre-push hook with no prompt —
  fixed in review (f8937167); the new cases fail on the unfixed guard
- [x] Review pass 1 (actionable): the dubious-ownership `## Not tested` entry was agent-runnable via
  `GIT_TEST_ASSUME_DIFFERENT_OWNER=1` — fixed in review (f8937167), entry cleared
- [x] Review pass 2 (blocking): value positions were found before shortened options were spelled out,
  so `git push --push-opt -- --no-verif --al origin` pushed every branch past the pre-push hook —
  fixed in review (32ce813a); the new cases fail on the previous guard
- [x] Review pass 3 (blocking): a short bundle with a second `o` (`-oo`) was read as taking the next
  word, so `git push -oo --no-verify -oo --all origin` was allowed — fixed in review (2c4c4a65)
- [x] Review pass 3 (actionable): digits were left out of short bundles, so `-4d` deleted and `-4f`
  forced with no prompt — fixed in review (2c4c4a65); all seven new cases allow on the previous guard
- [x] Review: the failure check's two-timeout bound (9s) failed on a loaded machine; raised to 11s,
  below the 12s the regression costs — fixed in review (2c4c4a65)
- [x] Review pass 4 (blocking): redirect targets reached the option passes, so a file named `--` or
  `-o` (`git push 2> -- --no-verif --al origin`) hid the options after it — fixed in review
  (e9cc89a8); the five new cases defer on the previous guard
- [x] Review pass 4 (actionable): Goals and Decision Log did not record that an option's value is no
  longer read as an option — fixed in review (plan record)
- [x] Review pass 5 (blocking): the redirect drop read quoted `'<'` and `'2>&1'` as redirects, so
  `git push -o '<' --no-verify -o '<' --all origin` was allowed — fixed in review (dc5298b7):
  splitCommands now flags words with an unquoted `<` or `>`, and only those are dropped
- [x] Review pass 5 (actionable): Goals and Decision Log did not cover redirect targets, which Git never
  receives — fixed in review (plan record)
- [x] Review pass 6 (blocking): quoted or escaped descriptor digits (`'2'>x`, `\2>x`) still marked a word
  as a redirect, so `git push -o '2'>/dev/null --no-verify -o '2'>/dev/null --all origin` was allowed —
  fixed in review (95fcb6cf): only unquoted digits before the operator make a redirect

### Verification
- Validation: clean on pass 1 at 02bd3fbe (fresh-context subagent). Two notes, not findings: a timeout
  outside any repository does not set the stall memo, so a later in-repository read in the same
  command waits out its own 3 seconds; and the separate value of `-o` is spelled out as an option, so
  `git push -o --re origin topic` asks.
- `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard` → 6/6 passed, no existing
  expectation changed
- `npm run check:prose` → 5/5 passed; `roborepo doctor` → passed
- CI fix after validation, not revalidated: 8dc859b9 treats a `.git` file whose `gitdir:` target is gone
  as no repository. CI's Git on Linux worded that error differently, so `rm f` in a leftover worktree
  folder asked instead of deferring. Covered by a new failing-Git case in the leftover folder.
- CI at 8dc859b9: ubuntu and windows-installer passed; macOS was cancelled twice because GitHub never
  assigned a macOS runner (capacity), so the full gate ran locally on macOS instead: `npm run check` →
  134/135 passed; `package-catalog-check.mjs` failed locally ("tighten should be last in Code
  Conventions"), which reads this machine's workspace packages and passed on ubuntu CI at the same commit
- CI at 8cf6665e: ubuntu, macOS and windows-installer all passed; the pull request is marked ready.
- Review: main (4ddb19c1, which also edits `push-guard.mjs`) merged in cleanly at dc7c5289;
  `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard` → 6/6 passed there.
  Validator pass 1 at dc7c5289 found the merged result coherent (main's new shared-call code makes no
  Git read) and raised the two findings above.
- `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard` → 6/6 passed at
  f8937167, 32ce813a, 2c4c4a65, e9cc89a8, and dc5298b7 (local; at dc5298b7 also every suite matching `hook`, 15/15, two of them outside the sandbox, which blocks their Git cache writes); `npm run check:prose` → 5/5 passed at 2c4c4a65
