---
id: gcd5050y
next_action: "The review is complete and waits for the user's approval of the reviewed commit in /plan-review; after approval, merge the pull request and run /plan-close."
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
It also changes how the same file reads a `git push`. Today the guard allows any push it does not
recognize as dangerous, so every shell or Git spelling it misreads becomes a silent push: a variable
after `--`, a shortened option such as `--al` for `--all`, a quoted `'<'`, a bundled `-oo`. Review found
seven such spellings. The guard will instead allow without a prompt only a push written in a plain,
fully understood form, and ask about everything else.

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
- A push is allowed without a prompt only when it is plain (see Allow only plain pushes). Any other
  push asks, or is denied where it is denied today. A spelling the guard misreads can then cost a
  prompt, never a silent push.
- With a working Git, every answer stays the same, with five exceptions:
  - A push that is not plain asks where it was allowed or deferred before. Examples: a quoted push option
    (`-o 'title=[WIP]'`), a push option that starts with `-` (`-o --force`, which was denied before), a
    bundle (`-qu`), or a shortened harmless option (`--set-up`).
  - A shortened push option that the guard acts on gets the answer of the full one (`--force-w` denies).
  - A push to a local path from outside any repository is denied instead of asked.
  - A redirect target, which Git never receives, is no longer judged as a push word.
    `git push origin topic 2> -f` writes to a file named `-f` and forces nothing, so it is left to the
    harness's rules instead of denied.
  - `&>` and `&>>` are read as redirects, as bash reads them, not as command separators, for every
    reader of the command. The words after one stay part of the same command:
    `git push origin topic &>/dev/null main` is denied where it was deferred, and
    `git push &>/dev/null --no-verify --all origin` asks, and `git push origin topic &>/dev/null`,
    which deferred, is allowed like `2>/dev/null`.
- The pushes the repository's own workflows run stay unprompted: `git push`, `git push origin <branch>`,
  `git push -u origin <branch>`, and these with `2>&1` or `2>/dev/null`.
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

### Allow only plain pushes

The guard reads a push in two steps. The reading in the next two sections finds what a push does and
keeps its denies and asks. This step then decides whether the push may run without a prompt at all.

A push is **plain** when every word Git receives is one of these, and every redirect around it is a
whole, unquoted redirect with at most a single-digit descriptor (zsh passes `12` in `12>x` to Git) and a
plain target (`2>&1`, `2>/dev/null`, `> out.log`):

| Word | Plain form |
| --- | --- |
| Option | Written out in full, as a word of its own, from this list: `-u`, `--set-upstream`, `-q`, `--quiet`, `-v`, `--verbose`, `-n`, `--dry-run`, `--progress`, `--no-progress`, `--follow-tags`, `--no-follow-tags`, `--atomic`, `--no-atomic`, `--porcelain` |
| Push option | `-o` or `--push-option` followed by a separate plain value, or `--push-option=<value>`, where the value is made only of ASCII letters, digits, and `. _ / @ : = , + -` and does not start with `-` or `=` (zsh reads `=git` as a path) |
| Separator | One `--`, after which every word is a remote or refspec |
| Remote or refspec | Made only of ASCII letters, digits, and `. _ / @ : -`, not starting with `-`. No `^` or `~`: zsh with `extendedglob` reads both as glob operators |

Each of these words must also be literal: `splitCommands` records, per word, whether it held a quote or
an escape (a `quoted` flag beside `expands` and `redirects`). A literal word with no `$`, backtick, brace,
glob, `<`, or `>` reads the same to the shell, to Git, and to the guard, so nothing about it can be
misread.

| The reading says | Plain | Not plain |
| --- | --- | --- |
| deny | deny | deny |
| ask | ask | ask |
| allow | allow | **ask**, naming the first word that is not plain |
| defer (a redirect into a file) | defer | **ask** |

Any `git push` word list that is not plain asks, including one the reading leaves to the harness. The
splitter reads `&>` and `&>>` as redirects, so in `git push -o &>/dev/null -o --all origin` every word
after the redirect is part of the push, as bash passes it to Git. The ask's reason says that the push is written in a form the guard
does not read, and to approve it only if expected.

Everything an agent's ordinary workflow runs stays plain: `git push`, `git push origin <branch>`,
`git push -u origin <branch>`, `git push origin HEAD:<branch>`, `git push -o ci.skip origin <branch>`,
and these with `2>&1` or `2>/dev/null`.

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
| Read every push spelling exactly as the shell and Git do, and allow what is not dangerous | Built first. Review found seven spellings it misread, each a silent push; shell grammar has more |
| A `git` stand-in on the agent's `PATH` that checks the arguments after the shell has expanded them | Sees exactly what Git receives, but is a larger change, and an agent can call `/usr/bin/git` around it |
| Drop the reading and keep only the plain-push allowlist | Simpler, but a shortened `--force-w` would ask instead of deny, and the reading's denies are already tested |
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
- [x] Record a `quoted` flag per word in `splitCommands`, beside `expands` and `redirects`, and reword
      the `redirects` comment: `a>b` is kept whole so its argument stays in place, not read as plain text
- [x] Add the plain-push check (in `classifyCommand`, see Decision Log): an allow or defer becomes an ask unless the push is plain
- [x] Make a `git push` word list that is not plain ask even where the reading returns no answer
- [x] Add the plain-push cases under Validation, and change the expectations that move from allow to ask
- [x] Update the docs under Documentation impact for the plain-push rule
- [x] Refuse a `git` program word or `push` subcommand word the shell can fill in (`git pus?`,
      `gi? push`, zsh `git pu(sh|ll)` and `=git push`) as an unread push, with cases and docs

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
| Working Git | `git push`, `git push origin topic`, `git push -u origin topic`, `git push --set-upstream origin topic`, `git push --follow-tags origin topic`, `git push -o ci.skip origin topic`, `git push origin -- topic`, each also with `2>&1` and `2>/dev/null` | allow, as today |
| Working Git | `git push origin topic > out.log`, `git push origin topic 2> -f` | defer |
| Working Git | `git push --set-up origin topic`, `git push -qu origin topic`, `git push -o 'title=[WIP]' origin topic`, `git push --push-option='title=a?' origin topic`, `git push -o --force origin topic`, `git push origin 'topic'` | ask, naming the word that is not plain |
| Working Git | Every bypass in `## Review` → `### Findings`, and `git push -o &>/dev/null -o --all origin` | ask or deny, never allow or defer |
| Working Git | `git push --force-w origin topic`, `git push origin main` | deny, as today |
| Working Git | `git pus? --no-verify --all origin`, `git pu[s]h …`, `git pu(sh|ll) …`, `git p* origin main`, `gi? push …`, `=git push …`, `/usr/bin/gi? push …` | deny (unread push) |
| Working Git | `git sta?`, `git l?g`, `git add *.js` | defer, as today |

The sleeping fake makes each case cost the full 3 seconds. Keep those cases few, and use the
Nth-read fake, which fails at once, for coverage.

Done when these pass:

- `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard`, with no existing
  expectation changed except those the plain-push rule moves from allow or defer to ask, each listed
  in the commit that changes it
- `npm run check:prose`
- `roborepo doctor`
- CI on the pull request, which runs the full gate

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/user/reference/claude-hooks.md`, Protected Branches | What happens when Git is slow or fails, for pushes, merges, branch moves, and deletes; which push words are checked for shell expansion, and that a glob as a separate option value is not; that a shortened option is read as the full one; the plain-push rule: which pushes run without a prompt, and that every other push asks |
| `docs/user/reference/codex-hooks.md`, Protected-branch push row | That a command whose Git read failed is denied |
| `docs/internal/hooks-internals.md` | The rule that a failed Git read throws, and where it becomes an answer; that a push is allowed only when plain, and why the reading alone is not trusted to allow |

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

- 2026-12-12 (user decision): Any brace list used as the program or behind a runner is refused
  outright, whatever it holds. Alternatives: keep expanding lists exactly and close the three
  remaining spellings (a git word past the word cap, a substitution or a quoted parameter in a list),
  or accept them as limits. Exact reading had a new gap on three passes in a row; an agent's ordinary
  commands never start with a brace list, and lists in arguments are read as before. The expander,
  its word cap and nesting limit were removed (ab448ae3).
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
  with Git's. The plain-push rule below then turns the "allow" half of this into "ask".
- 2026-12-11 (user decision, in review): The guard allows a push without a prompt only when it is
  plain, and asks about any other push (Allow only plain pushes). Review had found seven spellings the
  reading misread, each a silent push, and shell grammar has more. With the rule, a misread costs a
  prompt, never a silent push. Alternatives: keep reading every spelling and allowing what is not
  dangerous; a `git` stand-in on the agent's `PATH`; or rely on the hosting service's branch rules,
  which cover only repositories that set them and do not stop `--no-verify` skipping local hooks. Cost:
  an unusual but harmless push, such as one with a quoted push option, now prompts. The reading stays,
  for its denies. The plan returns to active for this change.
- 2026-12-11: The plain-push check runs in `classifyCommand`, right after `classifyPush`, not inside
  `classifyPush`. Alternatives: inside `classifyPush`, as the task list first said. `classifyCommand`
  already holds the per-word flags, sees the defer that a redirect into a file produces (which
  `classifyPush` never returns), and keeps the ordering that lets the `git -c` / environment-prefix
  refusal (a deny) win over the not-plain ask. One place covers all three of the reading's outcomes.
- 2026-12-11: `^` and `~` are not plain in a refspec or push-option value, so `HEAD~1:topic` asks.
  Alternatives: keep them, or allow them except first and after `:`. Under zsh with `extendedglob`
  both are glob operators anywhere in a word (`ma^x` can become `main`), and no workflow push needs
  them; the rule's point is that a plain word cannot be misread.
- 2026-12-12 (user decision): A `git` or `push` word the shell can fill in is refused as an unread
  push, and this joins this plan rather than a separate one. Validation found it outside the plan's
  first scope (same on main): `git pus? --no-verify --all origin`, with a file named `push` present,
  moved `main` past an always-refusing pre-push hook, and zsh `=git push …` needs no file. It is the
  same goal (a push the guard cannot read is never silent), and it reuses this branch's word flags.
  The matcher errs toward yes: any glob part may match anything, so an unusual spelling of an
  unrelated subcommand (`git p*`) is refused too. The plan returned to active for this change.
- 2026-12-12: The globbed-word review loop ended at the hard limit (12 passes). Passes 1–8 and 12 found
  defects in other spellings, each fixed; the brace-list requirement was held after three blocking
  passes in a row (Open questions). The pass-12 fixes (1d0b573a) were not revalidated. Alternatives at
  each pass were to widen the refusal or keep reading exactly; exact reading won while each gap had a
  clear fix that left everyday commands deferring.
- 2026-12-11: On Codex, a push that is not plain is denied (Codex turns every ask into a deny). The
  permission-request check `git push origin "feat"` moves from defer to deny accordingly; this follows
  from the plain-push rule and the Context table, so it was not escalated.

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
- [x] Review pass 7 (outside this plan's cause, same on main): an unquoted `&>` splits the command, so
  `git push -o &>/dev/null -o --all origin` defers while Git pushes every branch — escalated; the user
  chose the plain-push rule (Decision Log, 2026-12-11), which covers it — fixed (4b51079e): asks now,
  with a case in the failure check
- [x] Review pass 7 (note): the `redirects` comment in `splitCommands` reads as if bash keeps `a>b` as
  plain text — fixed (4b51079e)
- [x] Plain-push pass 1 (blocking): an unquoted `&>` mid-push was read as a command separator, so
  `git push &>/dev/null --no-verify --all origin` deferred while bash sends every word to Git (moved
  `main` past an always-refusing pre-push hook) — fixed (c2662cac): `&>`/`&>>` are redirect words;
  eleven new cases
- [x] Plain-push pass 1 (actionable): hooks-internals said the `&>` split was covered when it was only
  covered after a non-plain word — fixed (c2662cac)
- [x] Plain-push pass 2 (actionable): `^` and `~` counted as plain, but zsh with `extendedglob` globs
  them (`git push origin ^x` → `main`) — fixed (2c95fcb2); two new cases
- [x] Plain-push pass 2 (actionable): a `classifyCommand` comment still described `&>` as a separator
  — fixed (2c95fcb2)
- [x] Plain-push pass 2 (actionable): the plan's design text and Goals described the `&>` split as
  before c2662cac — fixed (plan record)
- [x] Plain-push pass 3 (actionable): a subshell's closing `)` was counted as a push word, so
  `(cd <topic> && git push -u origin topic)` asked, naming `)` — fixed (bb5f3461): the splitter's `(`
  and `)` words are left out of the plain check; new case defers
- [x] Plain-push pass 4 (blocking, a regression from bb5f3461): every unquoted `(`/`)` was dropped
  before the plain check, so zsh glob groups and qualifiers passed as plain (`ma(i)n`, `topic(N)`,
  and `f(e:./x:)`, which runs code) — fixed (1cf22424): only the `)` words ending the command are
  dropped; six new cases ask
- [x] Plain-push pass 5 (actionable): the `splitCommands` header still listed `&` as a plain separator
  and left `&>` out of `redirects` — fixed (f042c4cb)
- [x] Globbed-word passes 1–8 (blocking and actionable): false refusals from two glob words, xargs and
  other runners, partial and empty quotes, newlines, POSIX classes, redirects and their targets,
  process and zsh `=(…)` substitutions, catastrophic regex backtracking, `$(…)` in double quotes,
  functions and case arms, ANSI-C escapes, expanded heredoc bodies, and an empty `[]` that looped the
  guard — fixed (faa67f20 through 927a4cc1), each with deny, defer, or timing cases
- [x] Globbed-word passes 9–10 (blocking): nested brace lists, lists behind runners, a list past the
  word cap or holding `$x`, and `${IFS}` inside a list — fixed (d83d660f, 1bedd8a8). d83d660f's
  message repeats 927a4cc1's subject by mistake; 1bedd8a8's message records it
- [x] Globbed-word pass 11 (blocking): `git${IFS}push`, runners split by `${IFS}` (a regression), zsh
  null globs (`git x*(N) push`), a quadratic `${IFS:` pattern, and `${…}` read as a list — fixed
  (6bfa6977)
- [x] Globbed-word pass 12 (blocking): a `#` inside a glob qualifier (`x*(#qN)`) was read as a comment,
  hiding later commands; a null glob before the program; a quadratic null-glob pattern — fixed
  (1d0b573a), not revalidated (the loop's last pass)
- [x] Globbed-word passes 9–11 (blocking, held): brace lists that spell a push — escalated; the user
  chose to refuse any brace list used as a command (Decision Log), fixed (ab448ae3), not revalidated
- [x] Plain-push pass 6 (blocking): a plain redirect allowed a multi-digit descriptor, but zsh passes
  `12` in `git push 12>/dev/null` to Git as an argument (pushed into a local repo `12`, its hook ran)
  — fixed (960d974b): at most one descriptor digit; three new cases ask
- [x] Human review pass 1 (blocking): `spelledGitPush` skips a zsh null-glob word after `git` without
  testing it, so `git pus*(N) --all origin` (and `pu?h(N)`, `pu[s]h(N)`, `-C . pus*(N)`) defers while
  zsh expands it to `git push --all origin` when a file named `push` exists — fixed in review
  (92518286); five new deny cases
- [x] Human review pass 1 (actionable): where a command can run a script, `scanPushes` reads each
  argument word alone in `'all'` mode, so an argument brace list is refused as an unread push:
  `rm -f {a,b}.txt && bash run.sh`, `ls | xargs -I{} cp {} {},bak` deny (were ask or defer) — fixed
  in review (92518286): that reading refuses only a list that can form `git` or holds a glob or `$`;
  five new defer cases
- [x] Human review pass 1 (actionable): claude-hooks.md's "cannot see" list omits that a glob, brace
  list, or `=git` program behind a launcher outside the runner list (`arch`, `xcrun`, `gtimeout`) is
  not found, which hooks-internals.md already says — fixed in review (92518286), which also adds
  `arch`, `xcrun`, `gtimeout`, `gstdbuf`, and `gnice` as launchers, with three deny cases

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
- At 95fcb6cf the local suites were not trustworthy: the machine's load average was about 60–70, and
  two timing checks failed on it (the failure check's two-timeout bound, and a characterization hook
  run that was killed). Validator pass 7 at 95fcb6cf ran the failure check alone, which passed, and
  found no blocking or actionable finding in the branch's own reading
- Review stopped before a Result: the user changed the scope (plain-push rule), and the plan returns
  to active
- CI at 95fcb6cf: ubuntu, macOS and windows-installer all passed, including the two timing checks
  that failed on the loaded machine
- Plain-push rule at 4b51079e: `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard`
  → 6/6 passed; `npm run check:prose` → 5/5 passed; `roborepo doctor` → passed (105 checks). Only the
  expectations the plain-push rule moves changed, each listed in the commit message
- Plain-push validation: clean on pass 7 at 960d974b (fresh-context subagent; passes 1–6 each found
  and fixed a finding, recorded above). Pass 7 reran the failure check, the main push check, and
  `npm run check:prose`, all passed, and probed about 150 commands under bash 3.2 and zsh.
- At c2662cac: `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard,hook` → 15/15
  (agent-git-hook-trust-check and worktree-entry-trust-hook-check rerun outside the sandbox, which
  blocks their Git cache and plans-init writes)
- Behavior change noted by validation, intended by the plain-push rule: `git push --tags`, `--thin`,
  `--signed`, `-4`, `--recurse-submodules=check`, and `--prune` now ask (they were allowed)
- Base: main (038aa2ef) merged in cleanly at b2d936ce. Then
  `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard,hook,minimize,write-guard`
  → 17/17 passed (outside the sandbox); `npm run check:prose` → 5/5; `roborepo doctor` → passed
- CI at b2d936ce: ubuntu, macOS and windows-installer all passed
- After CI, pull-request review fixes at 1668dbbb, not revalidated: a quoted `git` or `push` word
  makes a push not plain; a `.git` file's Git folder name keeps a trailing space; the failure check
  drops an inherited GIT_CONFIG; two doc wordings. Failure check, main push check, and
  `npm run check:prose` passed there
- CI at 1668dbbb: ubuntu, macOS and windows-installer all passed
- Globbed-word refusal, 2026-12-12: the review loop ended at the hard limit (12 passes), not clean; the
  brace-list requirement is held (Open questions) and the pass-12 fixes at 1d0b573a were not
  revalidated
- At 1d0b573a: `protected-branch-push-git-failure-check` and `protected-branch-push-check` passed;
  `npm run check:prose` → 5/5 at 6bfa6977 (only code and tests changed after it); `roborepo doctor` →
  passed (105 checks) on push. The failure check ran with its one wall-clock assertion (a stalled read
  costs two timeouts) recorded rather than enforced, because the machine's load average was 40–50;
  CI runs it enforced
- Regression sweep at every pass: every earlier reviewer case set rerun and compared with the
  previous run; only intended decisions changed
- Accepted limits found by the loop: a spelled git behind a program outside the runner list is not
  found; a literal `git` counts in non-inert commands (`ls git p*` is refused); deep `$(` nesting
  fails closed to ask; a heredoc body kept for a possible script reader is read as code
- Brace-list refusal at ab448ae3, after the loop ended, not revalidated: `protected-branch-push-git-failure-check`
  and `protected-branch-push-check` passed; `npm run check:prose` → 5/5; `roborepo doctor` → passed
  (104 checks) on push. The regression sweep changed only brace lists used as commands, now refused,
  including `{a,b}`, `{git,status}`, `xargs {a,b}`, and an unclosed `{git,push`
- Base: main (6d084f0e, OpenCode harness) merged at 4e9ad136; its new word builder in `splitCommands`
  conflicted with this branch's redirect rules, which now use it. After the merge:
  `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard,hook` → 15/15 (two hook
  suites outside the sandbox); the regression sweep matched the pre-merge decisions. CI at 4e9ad136:
  ubuntu, macOS and windows-installer passed
- After CI, pull-request review fixes at 7f39761b, not revalidated: `setsid` is a runner; an escaped
  `\$(…)` in a heredoc body is text; the gate's rewritten readings refuse only a brace list that can
  form `git` (`python3 -c 'print("{a,b}")'` defers); the gate reads globs on `=` only at a word's
  start (`LC_ALL=C` before 2,000 heredocs went from 1.2 s to 0.1 s); `--abort`/`--quit` skip the
  checkout read; fixtures pass `--template=`. The 15 suites and `npm run check:prose` (5/5) passed
- CI at 7f39761b: ubuntu, macOS and windows-installer passed
- Human review, 2026-12-12: main (d78c239a, a README line) merged in cleanly at 154a1d00.
  `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard,hook` → 15/15 passed
  there. Validator pass 1 at 154a1d00 (fresh-context subagent, covering ab448ae3, 1d0b573a, 7f39761b,
  and the 4e9ad136 merge) found one blocking and two actionable findings, fixed in 92518286
- At 92518286: the same 15 suites → 15/15 passed; `npm run check:prose` → 5/5. Validator pass 2 at
  92518286 clean, with one note (a comment overstated which argument lists are still refused), fixed
  in 5caa609c (comment only)
- Known limits the validators saw, not fixed: `echo {g..g}it push --all origin | bash`, and a brace
  list inside a push built in a `node -e` string (`git p{u,x}sh --all origin`) defer, as before this
  review
- CI at 5caa609c: ubuntu, macOS and windows-installer passed. CodeRabbit skipped: it paused automatic
  reviews on this pull request after its reviewed-commit limit
- Approval answer: 2026-12-12, in the /plan-review session, the user chose "Approve 5caa609c" when
  asked to approve commit 5caa609c of this plan (pull request 157, CI green, review clean)

### Result
- Status: complete
- Reviewed implementation commit: 5caa609ca45bf5b2534eb218d7c59ab0c63bf052
- Base commit: d78c239a5d71bd4829e15405d5bf8b70ed7690e3

### Approval
- Decision: approved
- Reviewed implementation commit: 5caa609ca45bf5b2534eb218d7c59ab0c63bf052
- Confirmed by: the user

## Completion

Closed 2026-12-13 after pull request https://github.com/kirinmurphy/roborepo-alpha/pull/157 merged
into `main`. The push guard now treats a Git read that fails or times out as a reason to stop the
command rather than as "no protected branch here": a timed-out read is retried once, then the command
is denied with a retry message; any other failed read asks, quoting Git's error. A push runs without
a prompt only when it is plain, written in a form the shell and Git read exactly as the guard does;
every other push asks or is denied. Shortened options are read as the full ones, push words after
`--` and in option values are checked, and a `git` or `push` word the shell can fill in is refused as
an unread push.

## Verification

- Approved commit: 5caa609ca45bf5b2534eb218d7c59ab0c63bf052 (approval fresh; no authored commits after it)
- Absorbing commit: b277cbf206545700ec686defbb6531994c89b1f9
- Landed tree: `git diff 5caa609c b277cbf2` is empty, so main holds exactly the reviewed tree
- CI on main at b277cbf2: passed (check ubuntu-latest, check macos-latest, windows-installer), run https://github.com/kirinmurphy/roborepo-alpha/actions/runs/49068892844
- Focused checks on main at b277cbf2: `node scripts/test/run-checks.mjs --filter protected-branch-push,safeguard` → 6/6 passed
- Post-merge command: `roborepo update` → ok, no changes
- Docs of record checked against the landed code: `docs/user/reference/claude-hooks.md` (Protected
  Branches row, Which pushes run without a prompt, When Git is slow or fails),
  `docs/user/reference/codex-hooks.md` (protected-branch push row: denies on a failed read and on a
  push that is not plain), `docs/internal/hooks-internals.md` (`GitReadFailure`, only a plain push is
  allowed)
- `## Not tested`: the one entry was settled by an agent check during review
- Not verified at close: the known limits recorded under Review → Verification (a push built inside
  `echo … | bash` or a `node -e` string) remain, as accepted before approval
