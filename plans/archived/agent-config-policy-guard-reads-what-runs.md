---
id: ai09i38b
next_action: Ask the owner to approve the reviewed commit on PR 199 once CI and the Validator pass after the second 2026-12-29 decision are clean.
blocked_by: []
depends_on: []
related: [w4n8tq2d, vttxofoy]
reviewed_commit: f5e914e6bd1b5680256cc19a1cbd45520f7d9a59
worktree: policy-guard-reads-what-runs
case_study: skip
---

# Policy Guard Asks Only When a Call Runs `roborepo update`

## Summary

The push guard asks for approval before `roborepo update` shares a shell call with other commands,
because a companion command could change permission files after the guard compared them. Today it
also asks when `roborepo update` is only text inside a heredoc edit script or a multi-line command:
an edit script whose prose names the command gets the same prompt as a call that runs it. From
2026-12-24 to 2026-12-28 that was 7 of 28 permission prompts. This plan makes the shared-call and
unread-word asks depend on what the call runs, and keeps every case where text could reach a shell.

## Terms

| Term | Meaning |
| --- | --- |
| Push guard | `globals/system/safeguards/push-guard.mjs`, the shell hook that reads each agent shell call before it runs |
| Policy check | `classifyPolicyApply` in the push guard: asks before `roborepo update`, `roborepo delivery post-merge`, or `roborepo web` applies a permission policy nobody approved |
| Guarded command | One of those three commands |
| Shared-call ask | "`roborepo update` shares this shell call with …": the ask from `classifySharedCall` / `unsharedCompanion` |
| Unread-word ask | "options this hook cannot read": the ask when a `$`, backtick, backslash, or glob could hide an option such as `--accept-repo` |
| Digest comparison | The check that compares the permission files now with those the last update applied; it asks only when they differ |
| Data body | A heredoc body or quoted argument that a program reads as data or as non-shell code, never as shell commands |

## Context

Plan "Guarded Delivery and Dev Commands" (`w4n8tq2d`) made merged permission files install without a
prompt. It also limited what may share a call with `update` or `web`: a `cd`, an output redirect, and
`head`, `tail`, `cat`, or `grep` reading their output (Decision Log, 2026-12-21). Its first post-merge
check counted prompts over three working days and failed on this defect alone.

Measured on 2026-12-28 at f5e914e6 with
`node scripts/dev/count-permission-prompts.mjs --since 2026-12-24`: 28 prompts in 16 sessions, about
9 per working day against about 7 before. Seven came from the policy check on calls like these:

| Call shape | What ran | Ask |
| --- | --- | --- |
| `cat > <scratch>/edit.py <<'EOF' … EOF` then `python3 <scratch>/edit.py`, the Python holding plan or doc text that names `roborepo update` | Python editing a file | shares this shell call with a substitution, heredoc, or second line |
| `python3 - <<'EOF' …` editing a pull request body that names it | Python | same |
| Two lines of `perl -0pi -e 's/…/…/' README.md` | perl | same |
| `D=…; cat > $D/edit.py <<'E' …` then `python3 $D/edit.py`, the body holding lines that start `roborepo delivery wrap-up` and `roborepo update` | Python | shares this shell call with `roborepo delivery wrap-up` |

None of them ran a guarded command. Each shape was reproduced against the guard on main by calling
`decideShellRequest` directly.

## Current state

Verified at f5e914e6.

`decide` hands `classifyPolicyApply` the call with data bodies removed (`withoutHeredocBodies`). A
body is removed only when its command reads it as data (`cat`, `tee`, `git commit`, a host CLI), the
shell expands nothing in it, and no line of the call could run a script (`mayRunScripts`). So a lone
`cat > edit.py <<'EOF'` defers, but a following `python3 edit.py` keeps the body in the text.

`classifyPolicyApply` then:

```mermaid
flowchart TD
  A[Text names a guarded command's words in order, anywhere] -->|no| Z[No ask]
  A -->|yes| B{runsGuarded?}
  B -->|"mayRunShellText(text)"| C[classifySharedCall]
  B -->|"text has a newline, alias, function, or ()"| C
  B -->|a launched command runs the words: runsWords| C
  B -->|none| D[Digest comparison only]
  C -->|"companion found: heredoc, substitution, second line, other command"| E[Shared-call ask]
  C -->|none| F{Unread word?}
  F -->|yes| G[Unread-word ask]
  F -->|no| D
```

Three branches of `runsGuarded` fire on data:

1. **A newline.** `/\n|\b(?:alias|function)\b|\(\)/` matches every multi-line call, so two `perl -e`
   lines count as running `roborepo update`. `unsharedCompanion` then names the newline itself as the
   companion.
2. **An interpreter reading a script.** `mayRunShellText` is true for `python3 -` or `python3 file`,
   since any interpreter given a script rather than inline code may run shell text.
3. **A kept body read as shell.** When a later line runs the written file, the `cat` body stays in
   the text, and `launchedCommands` splits its lines as shell. A Python line that starts
   `roborepo delivery wrap-up` becomes a launched command, and `classifySharedCall` reports it as a
   base-moving companion.

Each branch exists for a real case. The newline and alias branches catch
`alias r=roborepo` + newline + `r update`. The shell-text branch catches `bash -c`, `eval`, `xargs`,
and a program from a variable. The kept body catches `cat > x.sh <<EOF … EOF; bash x.sh`.

Interpreter inline code is the one case the shell-text branch does not count: `mayRunShellText` skips
an interpreter whose code is in its arguments (`readsWordsAsCode`), and `launchedCommands` does not
read inside it. So `python3 -c 'import os; os.system("roborepo update; cp a b")'`, `perl -e` with
`system(…)`, and `node -e` with `execSync(…)` get the digest comparison alone today, with no
shared-call ask. Verified at f5e914e6 with `decideShellRequest`.

When `runsGuarded` is false, the digest comparison still runs on any call that names a guarded
command. So a mention still asks while the permission files differ from the last update. This plan
does not change that.

Tests: `scripts/test/hook-policy-snapshot-check.mjs` holds the policy-check cases, grouped as
"a call that could write a permission file after the check asks", "a mention … needs no prompt",
and "a run the CLI still dispatches … keeps both asks".

## Goals

- The `python3 -` shape above does not ask while the permission files match the last update. The
  two shapes that run a file a heredoc wrote, and the two-line `perl -0pi` shape, keep main's ask
  (Decision Log, 2026-12-29).
- Every case the policy check guards today still asks, including:
  - `bash <<'EOF'` with `roborepo update; cp a b` in the body;
  - `cat > x.sh <<'EOF'` with `roborepo update` in the body, then `bash x.sh`;
  - `eval "roborepo update; cp a b"`, and `$(…)` or backticks that could produce the command;
  - an alias or function defined in the call and then run;
  - a `python3 -` or `node -` heredoc script, or a written file an interpreter runs, that starts a
    subprocess and names `roborepo update`;
  - an interpreter running a file this call did not write (`python3 tool.py`), whose code the guard
    cannot read.
- Interpreter inline code (`-c`, `-e`, `--eval`) that starts a subprocess and names `roborepo update`
  now gets the shared-call ask too. Today it gets the digest comparison alone (Current state).
- A real `roborepo update` with a companion on a second line still gets the shared-call ask.

## Non-goals

- The digest comparison, its origin lookup, and `--accept-repo` stay as they are.
- The push and delete checks, and `withoutHeredocBodies`' reading for them, stay as they are.
- Loose matching of the guarded words stays: a wrapper, substitution, or alias must not hide a real
  `roborepo update` (`w4n8tq2d` Decision Log, 2026-12-21).
- Telling which Python, Node, or Perl code really runs a subprocess is out of scope. The test below
  is a word search, and errs toward asking.

## Proposed design

`runsGuarded` answers one question: could this call run a guarded command? Data cannot, so each
branch above gains the condition it lacks.

| Branch today | Becomes |
| --- | --- |
| Any newline, `alias`, `function`, or `()` | A line that defines an alias or function (`alias name=`, `name()`, `function name`), as read with data bodies removed. A newline alone no longer counts; the lines are read as separate commands by `launchedCommands` |
| `mayRunShellText(text)` | Shell readers as today: a shell, `eval`, `source`, a runner such as `xargs`, a program from a variable or a path, `env -S`, process substitution. An interpreter given a script counts only when its script could start a process (below) |
| A kept `cat`/`tee` body split as shell lines | Read as shell only when a shell, `source`, or a path runs the written file. When an interpreter runs it, the body is that interpreter's script, under the rule below |

**Could start a process.** An interpreter's script is a heredoc body fed to it, its inline code
(`-c`, `-e`, `--eval`), or a file the same call writes and it then runs, matched by the path word as
written (`cat > $D/e.py` … `python3 $D/e.py`). A path that differs in text, such as a relative path
after a `cd`, counts as a file the guard cannot read. The script could start a
process when it holds a subprocess call: `subprocess`, `os.system`, `os.exec`, `os.spawn`, `popen`,
`pty.spawn` for Python; `child_process`, `execSync`, `spawn` for Node; `system`, `exec`, backticks,
`qx`, or `open` with a pipe for Perl and Ruby. A script that runs a file the guard cannot read, such
as `python3 tool.py`, keeps today's answer: the guard cannot see its code.

`unsharedCompanion` keeps its rules for a call that does run a guarded command. It names the
companion the shell runs, not the newline: with `roborepo update` on one line and `cp a b` on the
next, the ask names `cp a b`.

Decision table, with the permission files matching the last update:

| Call | Today | After |
| --- | --- | --- |
| `cat > e.py <<'EOF'` (Python naming `roborepo update`) `EOF` then `python3 e.py` | ask | ask |
| `python3 - <<'EOF'` (string naming it) `EOF` | ask | no ask |
| Two `perl -0pi -e 's/…roborepo update…/…/' f` lines | ask | ask |
| `cat > e.py` body with a line `roborepo delivery wrap-up …`, then `python3 e.py` | ask | ask |
| `bash <<'EOF'` `roborepo update; cp a b` `EOF` | ask | ask |
| `cat > x.sh <<'EOF'` `roborepo update` `EOF` then `bash x.sh` | ask | ask |
| `eval "roborepo update; cp a b"` | ask | ask |
| `alias r=roborepo` newline `r update; cp a b` | ask | ask |
| `python3 - <<'EOF'` `subprocess.run(["roborepo","update"])` `EOF` | ask | ask |
| `cat > x.sh <<'EOF'` `roborepo update` `EOF` then `source x.sh` | ask | ask |
| `python3 tool.py # roborepo update` | ask | ask |
| `python3 -c 'import os; os.system("roborepo update; cp a b")'` | no ask | ask |
| `roborepo update` newline `cp a b` | ask | ask, naming `cp a b` |

The guard reads the call once, before it runs, so a subprocess word test over a script it can see is
as far as it can go. A script that hides the call (`getattr(os, "sys" + "tem")`) still runs under the
sandbox, which cannot reach the state root, and the digest comparison still asks on any call that
names the command while the files differ.

## Implementation plan

- [x] Add every row of the decision table to `scripts/test/hook-policy-snapshot-check.mjs`, in the
      merged-files block where `decision(command)` runs with the files matching: the four defer rows
      beside "a mention of a guarded command needs no prompt", the ask rows beside "a call that runs a
      guarded command is still checked". Assert the two-line row's reason names `cp a b`. Run it and
      confirm the four defer rows, the inline-code row, and the `cp a b` reason fail on main.
- [x] In `classifyPolicyApply`, replace the newline branch of `runsGuarded` with a test for a line that
      defines an alias or function.
- [x] Give the policy check its own shell-text test: `mayRunShellText`'s shell readers, plus
      interpreters only when their script (heredoc body, inline code, or a file this call writes) could
      start a process, and an interpreter running a file the call did not write. Leave
      `mayRunShellText` unchanged for the push scan that also calls it (`scanPushes`).
- [x] Read a kept `cat`/`tee` body as shell in `launchedCommands` only when a shell, `source`, or a path
      runs the written file; otherwise treat it as the running interpreter's script.
- [x] Make `unsharedCompanion` name the command on another line rather than the newline, for a call
      that runs a guarded command.
- [x] Update the comment above `runsGuarded` in `classifyPolicyApply`, which says a call that "spans
      lines" may run the guarded command, to say when a call counts as running one.
- [x] Update the **Merged permission files** paragraph in `docs/internal/hooks-internals.md` to match.
- [x] Run `node scripts/test/hook-policy-snapshot-check.mjs`, `node scripts/test/protected-branch-push-check.mjs`,
      and `node scripts/test/safeguard-characterization-check.mjs`.

## Validation

- `node scripts/test/hook-policy-snapshot-check.mjs` passes, with every row of the decision table as
  an assertion, and the defer rows, the inline-code row, and the `cp a b` reason failing before
  the change. Since the 2026-12-29 decisions only the `python3 -` row of the four defers.
- The existing groups in that check still pass unchanged: no ask case becomes a defer.
- `node scripts/test/protected-branch-push-check.mjs` and
  `node scripts/test/safeguard-characterization-check.mjs` pass, showing the push and delete checks
  are unchanged.

## Post-merge checks

- [ ] Run `node scripts/dev/count-permission-prompts.mjs --since <install date>` over at least three
      working days after `roborepo update` installs the merged guard. Expected: no prompt from a heredoc
      or multi-line edit script that only mentions `roborepo update`, and fewer than about 7 prompts a
      day in all. Needs the merge: the installed hook comes from the merged base, and the count reads
      sessions run after the install.

## Risks

| Risk | Mitigation |
| --- | --- |
| The subprocess word list misses a way to start a process, so a real update in an interpreter script shares a call unchecked | That script runs under the sandbox, which cannot write the state root; the digest comparison still asks while the files differ |
| Narrowing the newline branch drops a multi-line case the alias test misses | The existing "keeps both asks" group runs unchanged; add any case review finds |
| Changing how a kept body is read affects the push check | The change is in `launchedCommands`, which only the policy check calls; `withoutHeredocBodies` is not changed. The push checks run in the validation set |
| Inline code that names `roborepo update` beside a subprocess call now asks where it did not | Only while it also holds a subprocess word; the measured prompts held none |

## Open questions

None.

## Related plans

| Plan | Relationship |
| --- | --- |
| Guarded Delivery and Dev Commands (`w4n8tq2d`) | Landed dependency, in `review/`, merged at a2e089ba. This plan supersedes one rule of its 2026-12-21 Decision Log entry: a call that "spans lines" no longer counts as running a guarded command; a line that defines an alias or function still does. Its other rules stand. Its failed prompt-count check is handed to this plan's Post-merge checks; its own lifecycle is left to `/plan-close` there |
| A Delivery Command Replaces the Hand-Run Delivery Rule (`vttxofoy`) | Related, no conflict. It counts the same 28 prompts and leaves the 13 shared-call prompts to the guard; this plan fixes the 7 of those that ran no guarded command. Neither touches the other's code |

## Decision Log

- 2026-12-28: Written as a new plan so `w4n8tq2d` can close with its failed prompt count handed here.
  Owner's decision.
- 2026-12-28: Interpreter scripts are judged by a word search for subprocess calls, which carries out
  the owner's rule that `python3 -` reading a script that never runs a shell is data. Alternatives:
  treat every interpreter script as data, which lets `python3 -` run `roborepo update` beside a
  companion with no ask; or keep asking on every interpreter script, which keeps three of the four
  measured shapes asking.
- 2026-12-28 (promotion): Inline interpreter code (`-c`, `-e`, `--eval`) is judged by the same
  subprocess word search, so it gains the shared-call ask it lacks today. The owner's rule keeps every
  case of "interpreter code that starts a subprocess"; leaving inline code out would keep a real
  `roborepo update; cp a b` in `python3 -c` unchecked. Alternative: keep inline code digest-only, as
  today.
- 2026-12-28 (execution): Each heredoc body is placed by its reader in a separate reading step,
  `policyReading`, that the policy check alone uses, rather than by changing how `launchedCommands`
  splits a kept body. It reads the call with every body dropped (`withoutHeredocBodies`' skeleton),
  then adds back only the bodies a shell reads, and lists interpreter scripts apart. To pair a body
  with its command, `withoutHeredocBodies` gained an optional list that collects each body; its
  output for every existing caller is unchanged. Alternatives: teach `launchedCommands` which bodies
  to skip, which spreads the reader rules into a function other walks share; or re-scan heredocs in a
  second parser, which would duplicate the quote and comment tracking. When the bodies cannot be
  paired with their commands (a body inside an expanded body, an unclosed heredoc), the call counts as
  one that runs the guarded command, which is today's answer.
- 2026-12-28 (execution): Perl `s/…/…/`, `tr///`, and `y///` text is read as a pattern, not code,
  unless its `e` flag is set, before the subprocess word search. The measured `perl -0pi -e` edits
  replace README text, which names commands in backticks, and a backtick is a Perl subprocess word;
  without this they would keep asking. Alternative: drop backticks from Perl's list, which misses
  a backtick-quoted `roborepo update; cp a b` in real Perl code.
- 2026-12-28 (execution): An interpreter with no script this hook can read (a file no heredoc in the
  call wrote, `-m module`, a pipe into its standard input, or `make`, `pwsh`, `busybox`) counts as
  one that could start a process, as `python3 tool.py` does today.
- 2026-12-28 (execution): A plain `import tool` of a local module in an interpreter script is not
  treated as code the hook cannot read, so such a script gets the file comparison alone, as other
  data scripts do. Alternative: treat every import outside a small standard-library list as
  unreadable, which would make the measured `import pathlib` edit scripts depend on that list and
  ask whenever a script imports anything else. The sandbox, which cannot write the state root, and the
  file comparison still guard it, as the Risks table's first row says.
- 2026-12-28 (execution): On a call that spans lines, the guarded words in the arguments of a
  program whose code the guard does not judge (`uv run`, `npx`, `find -exec`, `ssh`, `docker`,
  `osascript`, `php -r`, and the like) count as running the command, as every multi-line call did
  before. Only programs this change judges are excluded: `roborepo` itself, programs that run
  nothing (`echo`, `grep`), pattern readers and interpreters with inline code, and data readers
  (`git commit -m`, `gh`). Alternatives: follow each launcher to the program it runs, which review
  showed has no end (package runners, `find -exec`, remote shells, git aliases); or accept these as
  digest-only, which a validator recommended since their one-line forms already are. The rule keeps
  every ask the old newline rule gave for them, and the four measured shapes do not use such
  programs. Their one-line forms keep the file comparison alone, as before.
- 2026-12-28 (execution): An interpreter option that loads another file before a written script
  (`node -r ./tool.js e.js`, `ruby -r./tool`, `perl -Mtool`) is treated like a plain `import tool`:
  the script is judged by its own words, and the loaded file relies on the file comparison and the
  sandbox.
- 2026-12-28 (execution): A file a heredoc wrote is judged by that body only when every command
  between the write and the run leaves files, the directory, and variables alone (`echo`, `grep`,
  `cat`, `chmod`, `mkdir`, another heredoc write). Commands after the run do not count.
  Alternatives: keep a list of programs that write folders (`rsync`, `unzip`, `tar x`, `cp -r`,
  `git checkout`), which has no end, as each review pass showed for word lists; or accept such
  rewrites as relying on the file comparison and the sandbox, which drops asks main gives. Trusting
  only known-quiet commands closes every rewrite shape the review found. It also keeps the measured
  scratch-script shape (write, run, then `rm`) deferring. A validator recommended it.
- 2026-12-28 (plan-review): The goal that every call the guard asks about today still asks was
  held after seven Validator passes in a row found new gaps in word lists of dangerous programs.
  Owner's decision: defer only shapes on an allowlist. Between a heredoc write and the
  interpreter run of that file, only other `cat`/`tee` heredoc writes may sit; a call with an
  `exec` redirect, a loop, a background job, or the run piped into a command that writes keeps
  main's ask. Perl and sed inline code reads as a pattern only when the whole code is
  substitutions (sed may add line-number addresses), none with an `e` flag, a line break, or an
  interpolation (`$name[`, `$name{`, `@{`, `${`, `(?{`); any other code is searched whole.
  Alternatives: keep closing named gaps, which never converged; or accept the gaps as covered by
  the file comparison and the sandbox alone, which drops asks main gives and leaves calls run
  outside the sandbox uncovered.
- 2026-12-29 (plan-review): The same goal was held again after three Validator passes under the
  allowlist found new gaps each time, most in trusting a file a heredoc wrote (the call's own
  commands, and state an earlier call left at that path, can change what runs). Owner's decision
  (option B): stop trusting heredoc-written files; an interpreter that runs any file counts as
  unread code, as on main, so the two Context shapes that run a written file ask again. The
  `python3 -` body and whole-substitution Perl/sed deferrals stay, with sed bracket expressions
  read as one unit. Alternatives: keep patching the allowlist and check the path on disk (A), or
  also drop the Perl/sed deferral (C).
- 2026-12-29 (plan-review, second): The first Validator pass under that decision found four more
  ways to hide code in Perl/sed text read as substitutions (`y/[/…/`, a `\%…%` address, `$\[…]`,
  `-M'5;…'`). Owner's decision (option C): drop the Perl/sed deferral. On a call that spans lines
  any Perl or sed code counts, as on main; on one line Perl is searched for process words and sed for
  its `e` command or flag. Only `python3 -` heredoc bodies with no process call now skip the
  shared-call ask. Alternative: keep the deferral and patch the four, which every pass so far had
  found new gaps in.
- 2026-12-29 (plan-review, third): awk follows the same rule as Perl and sed, since its literal
  stripping can be fooled the same way (`/[/]"/`). Owner's decision: accept that a program that runs
  nothing (`echo`, `printf`, `grep`) or a `python3 -` body may write a file a later command in the
  call runs without a shell reader (`> .git/hooks/pre-commit` then `git commit`, `npm run`,
  `PATH=. r`), with only the file comparison checking it. The same write through `cat > hook <<'EOF'`
  already gets the file comparison alone on main. Alternative: ask whenever such output is
  redirected into a file on a call that spans lines, which closes only the `echo` spelling.
- 2026-12-29 (plan-review, fourth): the companion rule becomes a closed list. On a call that spans
  lines and names the command, every program must be one the hook judges: `roborepo`, a program that
  runs nothing, a data reader (`git commit -m`, `gh`), or an interpreter, sed, or awk, whose code it
  reads; an assignment or wrapper before a program, git's `-c`, or `rg --pre` makes it unjudged.
  Owner's decision, because every pass had found another launcher, package script, or environment
  prefix that the arguments-only rule missed. Alternative: keep that rule and name launchers and
  environment-prefixed editors as an accepted gap.
- 2026-12-29 (plan-review, fifth): the judged programs shrink to the shapes agents were measured
  using: `roborepo`, a few programs that run nothing (`cd`, `ls`, `echo`, `grep`, `head`, `tail`),
  `rg` without `--pre`, `cat`, `tee`, `git add|commit|status|diff|log|show` with no git-wide option,
  `gh pr|issue create|edit|comment|view`, and interpreters, sed, and awk. Owner's decision, after
  three passes in a row each found a judged program with an option that runs code (`less
  --lesskey-content`, `git -C x rebase --exec`, `git --exec-path`, `gh config set browser`).
  Alternative: keep the wider list and patch each spelling.
- 2026-12-30 (plan-review, sixth): the check for words the shell rewrites reads the call in one
  left-to-right pass over quotes, escapes, and comments, and a quote left open asks. Owner's
  decision, after three passes in a row each found a way past the pattern-based check, the last
  through a comment's apostrophe pairing with a later quote. Alternative: keep the patterns and
  ask whenever quotes do not balance, which leaves their quadratic slowdown on long escaped input.
- 2026-12-30 (plan-review, seventh): on a call that spans lines and names the command, a `#` is
  trusted as a comment only at the start or right after a space, tab, or newline; any other unquoted
  `#` makes the call ask. Owner's decision, after three passes in a row each found a place where
  zsh reads a `#` as glob text that the guard took for a comment (`\r#`, `(#|f)`, `<->#(N)`). No
  measured shape holds such a `#`. Alternatives: ask on any unquoted `#`, which would also ask on
  ordinary comment lines; or ask on every multi-line call, as main does.
- 2026-12-30 (plan-review, eighth): Python code is searched for bare process words (`system`,
  `popen`, `exec`, `execv` and kin, `execfile`, `spawn…`, `eval`, `subprocess`, `runpy`,
  `importlib`, `__import__`) with no import grammar, and every Ruby and Node `-r` counts as loading a
  file, library names included. Owner's decision, after three passes in a row each found a form the
  syntax-aware reading missed or ran slowly on (`-T0r./x`, `if 1: from os import system`, a
  one-line `import (#` repeat). Cost accepted: Python prose that names one of those words asks; a
  word with a `/` after it is a path folder and does not. Alternatives: count all Python, Ruby, and
  Node code on such a call as unread, which would make the measured `python3 -` edit shape ask; or
  keep fixing each form.
- 2026-12-30 (plan-review, ninth): Python code skips the shared-call ask only when every import
  statement (one that starts a line or follows `;` or `:`) is a plain `import` or `from … import`
  of `pathlib`, `re`, `json`, or `textwrap`, no process word, builtin `compile`, or
  `__builtins__` appears, and no non-UTF-8 coding cookie is set. Owner's decision, after three
  passes in a row under the eighth decision each found standard-library routes the word list
  missed (`_osx_support`, `pickle`, `logging.config`, `exec_module`, `cProfile`). What is left
  is string building and builtin introspection, already accepted. Alternatives: count all Python on
  such a call as unread, which makes the measured `python3 -` edit shape ask; or keep adding words.
- 2026-12-30 (plan-review, tenth): In Python code, every dunder name but `__name__`, `__main__`, and
  `__file__` counts as a process word, and so do frame attributes (`f_globals`, `f_back`,
  `tb_frame`, `gi_frame`, `cr_frame`, `ag_frame`). Owner's decision, after three passes in a row
  under the ninth decision each found a route from the four listed modules to others
  (`__loader__`, `pathlib.os`, `__globals__`). With these counted, a search of what the four
  modules and the builtins reach found nothing that starts a process. Alternatives: add only
  `__globals__`, leaving `__closure__` and `__wrapped__` open; or count all Python on such a call
  as unread, which makes the measured `python3 -` edit shape ask.
- 2026-12-30 (plan-review, eleventh): A call longer than 32K characters that holds a guarded
  command's words asks before any reading runs (`POLICY_READ_MAX_CHARS`), and each quadratic
  reading found is fixed as well. Owner's decision, after passes 3, 4, and 5 under the tenth decision
  each found one more reading this branch added that went quadratic on a long run (sed's `e`,
  `alias`, Perl and Ruby before blanks). The cap bounds them all, main's redirect patterns on a
  digit run included; agents' measured edit scripts are a few thousand characters. Alternatives:
  fix each pattern only, or rely on the cap alone.
- 2026-12-31 (plan-review, twelfth): The review keeps fixing every slow input shape a Validator pass
  finds on the policy path, including shapes main is slow on too. Owner's decision, when asked after
  pass 2 under the eleventh decision found two more (a digit run, repeated heredoc openers), both
  slow on main as well. Alternatives: fix those two, then count only shapes this branch made slower
  than main, with main's slowness as separate work; or stop and record the shapes as known limits.

## Review

### Findings

- [x] An alias defined with options (`alias -- r=roborepo`) no longer counted as a definition — fixed (281dc4d1)
- [x] An interpreter running a file the call did not write lost its ask when it also read a heredoc on stdin — fixed (281dc4d1)
- [x] A written file a shell runs by another name (`bash < x.sh`, `bash ../x.sh`), and an interpreter script that starts `roborepo delivery post-merge`, lost the shared-call ask — fixed (281dc4d1)
- [x] Python's bare `system(` after `from os import system`, and `__import__`, were missing from the subprocess words — fixed (281dc4d1)
- [x] The hooks-internals paragraph left out bodies fed to an unknown program and bodies the shell expands — fixed (281dc4d1)
- [x] A companion on another line could be named as empty backticks (`X=1`) or as `true` — fixed (281dc4d1)
- [x] A written file loaded by another script the call runs (`import b`) was dropped as data — fixed (1ed3a6d8)
- [x] Heredoc scripts that load unread code (`exec(open(…))`, `runpy`, a relative `require('./…')`) lost the ask — fixed (1ed3a6d8)
- [x] A process call imported under another name (`from os import system as s`) was missed — fixed (1ed3a6d8)
- [x] A group or compound command's closing word was named as the companion (`}`, `fi`) — fixed (1ed3a6d8)
- [x] Perl `s{…}{…}` edits still asked, and the doc said the interpreter is always the named companion — fixed (1ed3a6d8)
- [x] A heredoc fed to a program the hook does not know (`uv run python -`, `sqlite3`, `osascript`) lost the ask — fixed (9e0489e9)
- [x] No tests for function definitions, `tee` writes, a redirect after the heredoc, or `. x.sh` — fixed (9e0489e9)
- [x] A substitution in an unquoted-delimiter heredoc body was hidden by the body's single quotes (`'$(roborepo update)'`) — fixed (0a6fb11d)
- [x] Bun and Deno words in the Node pattern were unreachable — removed (0a6fb11d)
- [x] A `trap 'roborepo update' EXIT` with a companion on the next line lost the ask — fixed (426a49a2)
- [x] A hashed command name (`hash -p … r`, then `r update`) lost the ask — fixed (426a49a2)
- [x] Python's import match ran past the import statement, so a `globals/system/` path asked — fixed (426a49a2)
- [x] The doc's subprocess-word list read as complete — fixed (426a49a2)
- [x] Multi-line calls whose launcher or remote runner holds the guarded words (`uv run python -c`, `npx tsx -e`, `find -exec sh -c`, `ssh host`, `osascript -e`) lost the ask with the newline rule; a git alias (`alias.x='!…'`) was not a definition — fixed (744238af)
- [x] A Perl variable such as `$s;` opened a fake substitution that hid the code after it — fixed (e80e7548)
- [x] sed's `e` command and `s///e` flag, and `mawk`/`nawk` `system()`, were excluded from the multi-line rule but never judged — fixed (e80e7548)
- [x] A gh shell alias (`gh alias set … --shell`) defined and run in one call was not a definition — fixed (e80e7548)
- [x] Perl (`readpipe`, `do './…'`, `require './…'`, `IPC::`, `eval`) and Ruby (`require_relative`, `load`, `eval`) code-loading words were missing — fixed (e80e7548)
- [x] Python's `import … exec…` word matched prose inside a string — anchored to a statement (e80e7548)
- [x] sed's `e` flag combined with others (`ge`, `Ie`) was not judged as starting a process — fixed (bc0d6543)
- [x] Ruby's pipe opens (`open("|…")`, `IO.read("|…")`) were missing from its word list — fixed (bc0d6543)
- [x] Code glued to its option (`perl -e'…' f`, `--eval=…`, `sed -e'1e …'`) was dropped with the option word — fixed (bc0d6543)
- [x] A parenthesized multi-line Python import of a process call was missed — fixed (bc0d6543)
- [x] `awk -f` and `sed -f` program files the call did not write were judged by their file names — fixed (bc0d6543)
- [x] A quoted `"s/"` in Perl opened a fake substitution; ragged comment wrapping — fixed (bc0d6543)
- [x] Python's `pty.spawn` was not a process word — fixed (0ca715f7)
- [x] awk's `||` and a `-F'|'` separator counted as pipes — fixed (0ca715f7)
- [x] File operands (`tests/e2e/x.md`, `system.log`) were searched as code, so one-line mentions asked — only code option values and sed's or awk's first operand are searched (0ca715f7)
- [x] Comment wrapping above the policy check — fixed (0ca715f7)
- [x] Combined flags (`node -pe`) and module options ending in `e` (`perl -Mautodie`, `perl -Mre`, `ruby -rtime`) hid the inline code, so those calls lost the shared-call ask — fixed (970519e8)
- [x] No snapshot rows covered combined flags or a value option before the code option — added (970519e8)
- [x] Interpreter code the shell fills in (`python3 -c "$C"`, `<<< "$C"`, an unquoted-delimiter body holding `$C`) was searched as the variable name and lost the shared-call ask that main gives — now unread code (9fee5c5d)
- [x] An inert program piped on to one the hook does not judge (`echo '…' | at now`, `| batch`, `| ssh host`) lost the shared-call ask — the pipeline is followed to its reader (9fee5c5d)
- [x] A file a heredoc wrote was judged by that body even when a later `>>`, `sed -i`, or `cp` changed it — it counts as written only while no other command writes or names it (9fee5c5d)
- [x] Python's bare `system (` in prose, an awk `/a|b/` pattern, and Perl's `open … || die` asked needlessly — fixed (9fee5c5d)
- [x] The hooks doc paragraph had one overlong line — rewrapped (9fee5c5d)
- [x] A heredoc-written file was trusted unless another command named the same path word, so a `cd`, a reassigned `$S`, code that copies a file, or a `mv` into a folder between write and run went unseen — only known-quiet commands may sit between (d13d5cde)
- [x] `gawk -i`/`-l` and `sed -l` values were read as the program, and `gawk -E` program files were not counted — fixed (d13d5cde)
- [x] Folder and tree writers (`rsync`, `unzip`, `tar x`, `cp -r`, `git checkout -- .`) between write and run (an `escalate` finding) — settled by the Decision Log entry above, fixed (d13d5cde)
- [x] Node's `process.binding` was not a process word — added (d13d5cde)
- [x] A scratch script run and then removed (`python3 e.py` then `rm e.py`) asked needlessly — commands after the run no longer count (d13d5cde)
- [x] A "quiet" command between write and run rewrites the file through `1<>`, a descriptor an earlier `exec 3>>e.py` opened, or `printf -v` changing the path variable (`leavesFilesAlone`, `commandParts`) — fix under the 2026-12-28 decision
- [x] A heredoc-fed `gh pr checkout` or `git commit -F -` between write and run counts as quiet (`leavesFilesAlone`) — fix under the 2026-12-28 decision
- [x] A run inside a loop (`while python3 e.py; do cp tool.py e.py; done`) treats the `cp` as after the run — fix under the 2026-12-28 decision
- [x] Perl and sed substitution stripping hides process calls: a `s/` after a space in a string or in a comment, `$a[system(…)]` and `$h{system(…)}` in a replacement, a sed `/s/` address or `#s/` comment before `1e …` (`PERL_SUBSTITUTION`, `SED_SUBSTITUTION`) — fix under the 2026-12-28 decision
- [x] The hooks-internals paragraph says quiet commands leave files and variables alone, which the four findings above contradict — fix under the 2026-12-28 decision
- [x] Lines added to `docs/internal/hooks-internals.md` (174, 183, 187, 190) and the push-guard comment near line 211 are not rewrapped — fix under the 2026-12-28 decision
- [x] The six findings above — fixed in review (360bf3ae)
- [x] The last heredoc write was not checked for writing the body alone; a `$(…)` or backtick in the run ran before it; a `<` after the heredoc replaced the body a writer or `python3 -` read; Perl punctuation and caret subscripts (`$-[…]`, `$#{…}`) interpolated code; the docs did not match — fixed in review (adc13497)
- [x] Commands before the write (`chmod a-w`, `set -C`, `mkdir`, `export PATH`), a conditional or piped write, a `PATH=` or `env -C` prefix on the run, a value option before the script (`ruby -I e.rb tool.rb`), and letter-delimited sed `e` (`sxQxQxe`) lost the ask; two doc lines were overlong — fixed in review (24c45a0d)
- [x] sed `/[/]/` bracket spans end the address or substitution early and hide an `e` command — fixed under the 2026-12-29 decision
- [x] `tee --a`/`--app` (GNU long-option prefixes) append but count as writing the body alone — settled by the 2026-12-29 decision: no heredoc-written file is trusted
- [x] A path an earlier call left as a folder or read-only file makes the heredoc write fail, and the run reads what was there — settled by the 2026-12-29 decision
- [x] A sed `y/[/…/` transliteration, a `\%…%` address, Perl's `$\[…]`, and code in `perl -M'5;…'` or `PERL5OPT` hid code in Perl/sed text read as substitutions — settled by the second 2026-12-29 decision: Perl/sed code on a call that spans lines always counts
- [x] `python3 - 3<<'EOF'` read the heredoc as the script while the interpreter read its piped standard input, and a `python3 -` script piped to `at`, `batch`, or `ssh` was not seen as shell — fixed in review (both now count as unread code)
- [x] awk code on a call that spans lines was still read through its literal stripper, which `/[/]"/` can fool — fixed in review (awk follows the Perl and sed rule)
- [x] `echo`/`awk` output redirected into a hook or script a later command runs without a shell reader skipped main's ask (an `escalate` finding) — settled by the third 2026-12-29 decision: accepted
- [x] The `STREAM_EDITORS` comment, three snapshot comments about substitution parsing, and the hooks doc's "an edit script whose text names it" no longer matched the code — fixed in review
- [x] A call that names the command through a program that runs nothing and also runs a launcher or package script (`npm test`, `uv run`), an environment-prefixed editor (`GIT_EDITOR='…' git commit`, `git -c core.editor`), a here-string to `at`, or `rg --pre` skipped main's ask (an `escalate` finding) — settled by the fourth 2026-12-29 decision: closed list of judged programs
- [x] `python3 tool.py -c '…'`, `python3 -m tool -c`, and `node tool.js -e` were read as inline code rather than a file run — fixed in review
- [x] The snapshot comment over the `python3 -` defer rows still described substitution edits — fixed in review
- [x] The closed list was gated on the shell text without heredoc bodies, so `git -c core.editor=… commit -F - <<'EOF'` and `PATH=. python3 - <<'EOF'` skipped it — fixed in review (heredoc bodies count)
- [x] `git grep -O`, `sort --compress-prog`, `ag --pager`, `printf -v 'a[$(…)]'`, and `[[ … 'a[$(…)]' ]]` were judged as running nothing — fixed in review
- [x] `node --import 'data:…'` and `--loader` values were skipped as module names, though a `data:` URL is code — fixed in review (counts as a file run)
- [x] Inline code stopped at the first `-e`, so Perl's and Ruby's later `-e` went unsearched — fixed in review (only Python stops)
- [x] `pipesOn`, set by `splitCommands` and `launchedCommands`, lost its only reader — fixed in review (removed)
- [x] Program-running options were matched by one spelling only: `rg --hostname-bin`, `sort --co=`, `ag --pag=`, `git grep --open=`, and `git grep -nO` skipped the closed list — fixed in review (per-program option table with accepted abbreviations)
- [x] `test -v` and `[ -v ]` evaluate a subscript as `[[` does, but stayed judged — fixed in review
- [x] Judged programs kept options that run code: `less --lesskey-content`, a git-wide option's value read as the subcommand (`git -C status rebase --exec`), `git --exec-path`, and `gh config set browser` (the requirement was held after three blocking passes) — settled by the fifth 2026-12-29 decision: judged list shrunk to measured shapes
- [x] A brace expansion outside quotes split into options the guard read as one word (`rg {--pre=./x.sh,x}`, `ruby -e 1 {-e,…}`, `node -e 1 {--import=…}`) — fixed in review (counts as unjudged)
- [x] Node's glued `--run=<script>` runs a package script but was read as a plain flag beside `-e` code — fixed in review
- [x] A judged program's word that the shell rewrites (`rg ${HOME/*/--pre=…}`, `$(echo --pre=…)`, `rg --pr?=…`, `node -e 1 ${…/-e} '…'`, a brace group holding `\ ` or `${HOME}`) became an option the shapes never saw — fixed in review (9d25f070)
- [x] A comment's apostrophe paired with a later quote hid a rewritten word from the quote masking (`echo roborepo update # it's` … `rg ${HOME/*/--pre=…}` … `"'"`), and the double-quote pattern took ~17 s on 100k escaped characters (the requirement was held after three blocking passes) — settled by the sixth decision: single-pass scanner
- [x] The doc's sentence on assignments and rewritten words had a stray comma and nested parentheses — fixed in review
- [x] The scanner split words and opened comments on any JavaScript whitespace (`\r`, a no-break space) and after a backslash-newline, so `rg x f\r# ${HOME/*/--pre=…}` hid a rewritten word in what the shell reads as one word — fixed in review (words split as the shell splits them)
- [x] The `runsUnjudgedProgram` comment still said a backslash counts outside single quotes, where the scanner counts it outside all quotes — fixed in review
- [x] The program check's comment reader still took `\r`, a no-break space, and other non-shell whitespace for a blank, so `git log -1\r# ; roborepo update ; cp …` hid commands the shell runs; and zsh reads `(#|f)` as a glob, not a comment — fixed in review (the scanner counts both)
- [x] zsh reads `<->#(N)` and `(|)#(N)` as one glob word, but both readers take the `#` after `>` or `)` for a comment and drop the rest of the line (held after three blocking passes) — settled by the seventh decision: a `#` is a comment only after a blank
- [x] A blank-led `#` inside an open `(` is arithmetic (`(( #x ))`) or zsh pattern text (`ls ( #x|zz)`, `case x in ( #x)`), not a comment, so the guard dropped commands the shell runs — fixed in review (a `#` inside an open `(` counts)
- [x] The scanner comment and doc said a `#` counts inside any open `(`, where the code counts `(` against `)` — fixed in review (a73e1bcd)
- [x] Node `-r`/`--require` and Ruby `-r <path>` preload a file, `exec (` with a space, and a Python import split over lines hid a process call (CodeRabbit) — fixed in review (cfdba8a6)
- [x] Ruby `-r` inside a flag group (`-wr./tool`), a CRLF or CR backslash join, and a `#` in a string before `import (` still hid it; the joined reading made the import-line pattern quadratic on blank lines — fixed in review (423c8b50)
- [x] Ruby `-r` after `-S` or `-K<kcode>` and a form feed before a Python import still hid a process call, and repeated `import (` or CR-only bodies were quadratic — fixed in review (7270c092), with a timing check for long Python bodies
- [x] Ruby `-T0r./x`, a Python import after a compound-statement colon, and a one-line `import (#` repeat (quadratic) (held after three blocking passes) — settled by the eighth decision: bare process words, every Ruby and Node `-r`
- [x] `multiprocessing` and `ctypes` start or load code with no process word, and a full-width spelling (`ｓystem`) runs as the plain one; dead `-r` option-value entries were left behind — fixed in review (7b6d9c49)
- [x] A non-UTF-8 coding cookie (`# coding: utf-7`) hid every word; `_ctypes`, `_imp`, `ProcessPoolExecutor` with a set `sys.executable`, `_winapi`, `zipimport`, and `addsitedir` start or load code with no listed word — fixed in review (1709ab6d)
- [x] A U+2028 before a coding cookie, and about 20 standard-library routes with no listed word (`_osx_support`, `uuid`, `ensurepip`, `pickle`, `logging.config`, `exec_module`, `evalfile`, `cProfile.run`, …) — (held after three blocking passes) settled by the ninth decision: an import allowlist
- [x] `__loader__`, `__spec__`, and `_frozen_importlib` load a file with no import statement, and `help('m')` imports any module by name; the doc still said `import tool` skips the ask — fixed in review (66461ee6)
- [x] Listed modules hand out `os` and `sys` (`pathlib.os`), whose `_execvpe`, `exec_module`, and `addpackage` escaped the word list; `breakpoint()` runs a `.pdbrc` — fixed in review (8c89b0fd)
- [x] `__globals__` with literal keys reaches `warnings` and `dis` from `pathlib` and `re` — (held after three blocking passes) settled by the tenth decision: every dunder counts (73b168fa)
- [x] The `(?<![A-Za-z0-9])_*` prefix went quadratic on a long run of `_` (153 s at 250K); the comment and docs overstated the trailing-`_` rule — fixed in review (73b168fa)
- [x] The word-start lookbehind let `exec_exec_…/` rescan from each `exec` (12 s at 256K); the separate `__import__` alternative was redundant — fixed in review (997bfd75)
- [x] No test timed the `exec_…/`, `spawn_…/`, dunder, or `_` runs whose backtracks were fixed — fixed in review (26be36c9)
- [x] The sed `e` pattern, Perl and Ruby `open … |`, and awk literal stripping were quadratic; Node `--config-file`, `--experimental-default-config-file`, and `--env-file` load code and lost main's ask; the docs hid the ask conditions in one long parenthetical — fixed in review (ca2741be)
- [x] Node `--build-snapshot-config` (and the SEA build options) run a builder before `-e`; the `alias` check scanned each word to the line end (11 s at 256K); the docs left out the Node file options and the piped `open` — fixed in review (af89ef71)
- [x] Perl `do`/`require` and Ruby `require`/`load`/`IO.x` followed by a long blank run are quadratic — (held after three blocking passes) settled by the eleventh decision: fixed, and calls over 32K ask (c208b5a5)
- [x] The guarded-command pick backtracked over every pair of repeated words (14.5 s at 32K) and the cap never reached it; the long-text rows tested only the cap, and nothing asserted its decision; the ratio check barely caught the old patterns — fixed in review (502b9878)
- [x] A long digit run (`simpleCommands`, `unsharedCompanion`) and repeated `<<E` lines (`withoutHeredocBodies`, `withoutComments`) were quadratic on the policy path (3 s and 19 s at 32K); the alias and cookie ratio rows passed on their old patterns; the ratio baseline could go negative under load — fixed in review (ac5e26fe)
- [x] CI: the OpenCode reader-limit check relied on repeated `cat <<EOF` lines being slow to read — fixed in review (2117e307)
- [x] Many heredoc openers on one line (`withoutHeredocBodies`) re-read the line at each opener (over 20 s at 32K), and the quote mask in `unsharedCompanion` and `definesDeferredCommand` backtracked on an open quote ending in a lone backslash; the over-cap timing comment named readings that block never reaches — fixed in review (185e88cd)
- [x] Base moved: main (#238) turned the shared-call and unread-word asks into refusals (`refuseCallShape`) and runs `classifyPolicyApply` after every other refusal; the merge keeps this plan's rules for when they apply, and the size cap and unread-code rule now refuse the same way — resolved by hand in the merge (4c1241b0, 0ef5b63e); the cap's refusal, where the eleventh decision said ask, is for the human to confirm
- [ ] Heredoc reader clears its comment risk when `withoutComments` returns a line unchanged because its quotes do not balance, so a later opener reads a comment's words as the command and drops a body that main keeps: `` `x >#'` ' <<A \' <<B `` with a `git push origin main` body defers where main denies (pass 4)
- [ ] A `#` after `>`, `<`, `)` or a backtick, even inside quotes or `[[ ]]`, sends every later opener on the line to the full reading: quadratic, 30–60 s at 31K, about twice ac5e26fe on the backtick shape (pass 4)
- [ ] `roborepo update; eval eval …` recurses once per `eval` in `launchedCommands`: quadratic, and a stack overflow at about 8K characters turns the refusal into an ask; main is the same (pass 4)
- [ ] Comments still say ask for what now refuses: hook-policy-snapshot-check.mjs:833 and :861, push-guard.mjs:4190 (pass 4)
- [ ] Plan text still says ask for the shared-call and unread-word outcomes (title, Summary, Terms, the Ask columns, Goals, Risks), and the Documentation impact row for claude-hooks.md is stale since #238 (pass 4)
- [x] The `--experimental-sea-config sea.json` snapshot row passes on the old code; the docs leave out the SEA build options and `--build-snapshot` — fixed in review (c208b5a5)

### Verification

- Before the change, on main at f5e914e6: the four defer rows, the three inline-code rows
  (`python3 -c`, `perl -e`, `node -e`), and the `cp a b` reason failed against the new assertions
  (soft run of `hook-policy-snapshot-check.mjs` with failures collected).
- After the change at 81f53c30: `node scripts/test/hook-policy-snapshot-check.mjs` passed,
  `node scripts/test/protected-branch-push-check.mjs` passed, and
  `node scripts/test/safeguard-characterization-check.mjs` passed (58 cases on every recorded
  harness). `node scripts/test/run-prose-checks.mjs` passed 5/5 for the doc change.
- Validator pass 1 (fresh-context subagent) at 81f53c30: 3 blocking and 3 actionable findings, all fixed in 281dc4d1.
- CI at 81f53c30: passed (check on ubuntu-latest and macos-latest, windows-installer).
- Validator pass 2 at 281dc4d1: 2 blocking and 2 actionable findings, all fixed in 1ed3a6d8; the
  guard suites and prose checks passed again at 1ed3a6d8.
- CI at 1ed3a6d8: the macOS check was cancelled (GitHub could not be reached for its log); the
  run was superseded by the next commit, not retried.
- Validator pass 3 at 1ed3a6d8: 1 blocking and 2 actionable findings, all fixed in 9e0489e9, along
  with its notes (Ruby no longer read with Perl's substitutions, Node's `spawn` word narrowed, a
  definition named as one, a shared helper for interpreter programs); the guard suites and prose
  checks passed at 9e0489e9.
- Validator pass 4 at 9e0489e9: 1 blocking and 1 actionable finding, fixed in 0a6fb11d with its
  naming notes (loop and test headers skipped in companion names; the unread-code check renamed);
  the guard suites and prose checks passed at 0a6fb11d.
- CI at 0a6fb11d: `check (ubuntu-latest)` (the full local parity gate) and `windows-installer`
  passed; `check (macos-latest)` was cancelled at 15 minutes, as it was at 9e0489e9 and on main's own
  latest run at 0e94a20c (07:01:58 to 07:16:58). A cancellation that did not time out is reported,
  not retried.
- Validator pass 5 at 0a6fb11d: 1 blocking and 3 actionable findings, fixed in 426a49a2 (with the
  `.execute(` and `-X dev` notes); the guard suites and prose checks passed at 426a49a2. Not taken:
  passing `withoutHeredocBodies` an options object, a style note on an existing signature.
- CI at 426a49a2 was superseded by 744238af before it finished.
- Validator pass 6 at 426a49a2: no blocking findings; 1 actionable `fix` and 1 `escalate` with the
  same cause (calls on several lines that the old newline rule covered), both settled by one rule in
  744238af (Decision Log), with its test and formatting notes. The snapshot check, the push and
  characterization checks, and the prose checks passed at 744238af.
- Validator pass 7 at 744238af: 2 blocking, 2 actionable, 1 note, all `fix`, fixed in e80e7548 with
  tests. The snapshot check, the push and characterization checks, and the prose checks passed at
  e80e7548.
- Validator pass 8 at e80e7548 (the soft limit): 4 blocking and 1 actionable `fix`, and 3 notes,
  fixed in bc0d6543 with tests (the file-name note, which errs toward asking, was left). The blocking
  findings earn pass 9. The snapshot check, the push and characterization checks, and the prose
  checks passed at bc0d6543.
- Validator pass 9 at bc0d6543: 1 blocking, 2 actionable, 1 note, all `fix`, fixed in 0ca715f7
  with tests. The blocking finding earns pass 10. The snapshot check, the push and characterization
  checks, and the prose checks passed at 0ca715f7.
- Validator pass 10 at 0ca715f7: 1 blocking, 1 actionable, both `fix`, fixed in 970519e8 with
  tests. It found no call that asks on main and only reaches the file comparison on the branch. The
  blocking finding earns pass 11. The snapshot check, the push and characterization checks, and the
  prose checks passed at 970519e8.
- Validator pass 11 at 970519e8: 3 blocking, 0 actionable, 3 notes, all `fix`, fixed in 9fee5c5d
  with tests. A three-way probe (main, 970519e8, 9fee5c5d) changed only the intended cases. The
  blocking findings earn pass 12, the hard ceiling. The snapshot check, the push and
  characterization checks, and the prose checks passed at 9fee5c5d.
- Validator pass 12 at 9fee5c5d: 2 blocking, 1 actionable (`escalate`), 1 note, fixed in d13d5cde
  with tests. A three-way probe (main, 9fee5c5d, d13d5cde) over every review pass's cases changed
  only the intended ones. The loop ended at the hard ceiling of 12 passes, and these last fixes were
  not revalidated by a fresh pass. The snapshot check, the push and characterization checks, and
  the prose checks passed at d13d5cde.
- Base merged at 3a3c5c0a: CI passed on Linux, macOS, and the Windows installer. The two delivery
  tests the merge touched passed.
- Pull request review comments at 3a3c5c0a: six were fixed in 6086a678 with snapshot rows. The
  seventh, a quoted alias, already asked and was answered with a regression row. A three-way probe
  over every review pass's cases changed only the intended ones. The guard checks passed, and CI
  passed on all three jobs at 6086a678. No Validator pass covers these fixes; `/plan-review`'s does.
- Plan review, 2026-12-28: main merged cleanly at 1c635979 (no hand resolution). CI passed on
  all three jobs (check on ubuntu-latest and macos-latest, windows-installer) at 1c635979.
  `hook-policy-snapshot-check.mjs`, `protected-branch-push-check.mjs`,
  `safeguard-characterization-check.mjs`, and `run-prose-checks.mjs` passed at 1c635979.
- Plan review Validator pass 1 at 1c635979: 4 blocking, 1 actionable, 1 note, all reported as `fix`.
  Each blocking case asks on main and gets only the file comparison at 1c635979, confirmed by
  calling `decideShellRequest` from main and from the branch on the same twelve calls. The goal
  they break has drawn blocking findings on seven passes in a row, so they are held and escalated
  (Open questions), not fixed. Push and delete checks: unchanged. No diff text cites a plan.
- Under the 2026-12-28 decision, Validator passes 1–3 (360bf3ae, adc13497, 24c45a0d) each found
  blocking cases that ask on main and get only the file comparison at the branch, confirmed with
  `decideShellRequest` from both. Passes 1 and 2 were fixed (adc13497, 24c45a0d); pass 3's are held.
- At 24c45a0d: `hook-policy-snapshot-check.mjs`, `protected-branch-push-check.mjs`,
  `safeguard-characterization-check.mjs`, and the prose checks (5/5) passed; every case from
  passes 1 and 2 asks again, and the four measured shapes still get the file comparison alone.
- At 281dc4d1: `hook-policy-snapshot-check.mjs`, `protected-branch-push-check.mjs`, `safeguard-characterization-check.mjs` (58 cases), and the prose checks (5/5) passed.

- Under the sixth decision, Validator passes 1–3 (a47ccdc5, e44ac6e4, 89eb076e) each found a place
  where the guard read a `#` or blank differently from bash or zsh; passes 1–2 were fixed
  (e44ac6e4, 89eb076e) and pass 3 was held and escalated, settled by the seventh decision.
- Under the seventh decision, Validator pass 1 at 29f66a4e found the `(` case (fixed in 73e8519a);
  pass 2 at 73e8519a was clean, checked against main on every earlier case file and under
  `/bin/bash -c` and `/bin/zsh -c`, with one comment note fixed in a73e1bcd (comment and doc only).
- At 73e8519a: `hook-policy-snapshot-check.mjs`, `protected-branch-push-check.mjs`,
  `safeguard-characterization-check.mjs`, and the prose checks passed; at a73e1bcd the prose checks
  (5/5) and the snapshot check passed.
- On 100k-character inputs the branch stays linear: the escaped double-quote case takes about
  0.1–0.2 s at the branch against 2.4–7 s on main; other inputs are within about 1.5× of main.

### Result

- Status: pending
- Reviewed implementation commit: 1c635979a6967233496b9e8129ac089486756e65
- Base commit: 43b68d3e64daa7fe71d0ac15240cc05b0a24bcb5

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/hooks-internals.md` | The **Merged permission files** paragraph lists "it spans lines or defines an alias or function" among the reasons a call may run the guarded command: replace with the new `runsGuarded` rules and the subprocess test for interpreter scripts |
| `docs/user/reference/claude-hooks.md`, `docs/user/reference/codex-hooks.md` | No change: neither describes the shared-call ask; `codex-hooks.md` describes only the digest refusal, which this plan keeps |
