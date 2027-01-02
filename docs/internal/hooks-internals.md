# Hooks Internals

Implementation detail for the hooks roborepo installs: script locations, output protocols, ordering,
and harness-protocol findings. User-facing summaries are in
[Claude Hooks](../user/reference/claude-hooks.md) and [Codex Hooks](../user/reference/codex-hooks.md).

## Safeguards Core

The push guard and the write-scope check decide once, in a harness-neutral core, and each harness
runs that core through a thin entry that speaks its own hook protocol.

```mermaid
flowchart LR
  CE["Claude entries<br/>hooks/protected-branch-push.mjs<br/>hooks/provider/repo-write-scope.mjs"] --> P
  XE["Codex entry<br/>hooks/protected-branch-push.mjs<br/>+ codex-shell-identity.mjs"] --> P
  P["claude-pretooluse.mjs<br/>hook input → request<br/>decision → answer"] --> C1[push-guard.mjs]
  P --> C2[write-scope.mjs]
  OE["OpenCode plugin<br/>roborepo/plugin"] --> B
  B["bridge.mjs<br/>(in-process hosts)"] --> K[bridge-child.mjs] --> C1
  K --> C2
```

| File | Role |
| --- | --- |
| `globals/system/safeguards/push-guard.mjs` | `decideShellRequest(request, context)`: pushes, deletes, merges, branch moves, forge CLI writes, nested agent launches |
| `globals/system/safeguards/write-scope.mjs` | `decideFileRequest(request, context)`: the `repo-write-boundary` behavior for file reads and writes. Every path is judged twice, as the OS walks it (each link followed before a later `..`, in the path or in a link's own text) and as text (`x/..` dropped first, as Claude Code's Write does), and the stricter answer wins, so neither reading carries a write past the boundary |
| `globals/system/safeguards/claude-pretooluse.mjs` | The PreToolUse protocol Claude speaks and Codex copied: hook input to request, decision to answer |
| `globals/system/safeguards/answer.mjs` | Turns a decision into an answer; an `ask` becomes `deny` where the harness cannot ask |
| `globals/system/safeguards/bridge.mjs`, `bridge-child.mjs` | The in-process bridge (see [Harness Provider Interface](harness-provider-interface.md#safeguards-protocols-bridge-and-floor)) |
| `globals/system/hooks/claude/protected-branch-push.mjs` | Claude's push entry |
| `globals/harnesses/claude/hooks/repo-write-scope.mjs` | Claude's write-scope entry |
| `globals/harnesses/codex/hooks/protected-branch-push.mjs`, `codex-shell-identity.mjs` | Codex's push entry, and its reader for whether Codex's shells act as a Git host's bot |
| `globals/harnesses/opencode/plugin/` | OpenCode's plugin, which calls the core through the bridge (see [OpenCode Plugin](#opencode-plugin)) |

The core is one source, installed as `safeguards/` beside `hooks/` in each harness home
(`manifests/platform/manifest.tsv`, `manifests/platform/presets.json`): by the `base` bundle for
Claude, because Claude's base settings register the write-scope entry whatever bundles are
selected, and by the `hooks` bundle for Codex, whose entries come with that bundle. Every Claude
permissions render also installs any core file missing from `~/.claude/safeguards/`, beside the
write-scope entry it copies to `hooks/provider/` (`ensureClaudePermissionHookAssets` in
`scripts/cli/permissions-render.mjs`); it never replaces an existing one, which the base bundle
updates under your conflict policy. It imports only
Node built-ins, because it runs as installed files with no repository modules beside it. The one
exception is `bridge-child.mjs`: for a file write from an entry that sets `writesInWorktrees`, it
loads `worktreeEntryDecision` from the hook snapshot, and trusts no worktree when that fails.

**Requests, context, decisions.** A request is `{ kind: 'shell' | 'file-read' | 'file-write',
command, filePath, cwd, sandboxBypassRequested }`. The entry supplies the context only its side
knows: `gitHooksDir` (the pre-push backstop), `backstopWired` (whether the harness's shells route
git through it), `shellsActAsBot(entry, botDir)`, `harnessHomes` (no temporary location may hold
or sit inside one), `temporaryLocationsFor` (the harness whose `temporaryLocations` count; the push
guard counts every entry when it is absent, as Codex's is; `TMPDIR` counts too unless the list gives
it to other harnesses only), and for the write-scope check `guardedProjectFiles`
(files in a checkout, such as Claude's project settings and `.mcp.json`, whose writes it never
approves) and `trustsWorktree(cwd, checkoutRoot)` (whether a write may also land in that other
checkout; the bridge supplies it for `writesInWorktrees`, which only OpenCode's plugin sets). A decision is `{ decision: 'allow' | 'ask' | 'deny' | 'defer', reason }`; `defer` is no
answer, which leaves the call to the harness's own rules. The core never knows which harness called
it: Codex's `config.toml` reading, paths resolved from the entry's own folder, the `ask` to `deny`
rewording, the harness homes and project files, and the tool-name lists all live in the entries. A
verified push needs both halves of the backstop: when `gitHooksDir/pre-push` is missing or not
executable the core defers, so the harness's static rules decide; when it is installed but
`backstopWired` is false the core asks. The core reads the
permission manifest only from the hook snapshot in `~/.roborepo/hook-snapshot/`
(`scripts/cli/hook-snapshot.mjs`), never from the application folder, which agents may be editing.

**Failed Git reads.** The push guard's one Git helper, `git()`, returns Git's output, or `''` when
Git said it found nothing (exit 1 by default, 2 for `git remote get-url`, and the messages
`not a git repository`, `must be run in a work tree`, `cannot use bare repository`, `No such ref`,
read with `LC_ALL=C`), or when the folder is missing or lies in no repository (a walk up the real
path for `.git` or a bare repository's `HEAD`, `objects`, and `refs`; `GIT_DIR` counts as one, and a
`.git` file whose `gitdir:` target is gone does not, since Git versions word that error differently). Any
other failure throws `GitReadFailure`, so a caller that forgets about failure stops the command. The
throw is caught only where a simple command is judged: around `classifyPush` in `classifyCommand`,
and around each Git-reading judgment in `judgeCommand`. There `gitReadFailed` turns it into that
command's answer (deny with a retry for a timeout or kill, ask quoting the error otherwise), joined
to the rest through `stricter()`, so a deny found elsewhere in the command survives. `classifyPush`
keeps a deny that needs no read (a refspec naming a fixed protected name) before rethrowing. A read
that times out inside a repository runs once more (`TIMEOUT_RETRIES`) before it counts as stalled.
The first stall or kill is remembered for the rest of the decision (`stalledGit`, cleared by
`decide()`), and later reads inside a repository throw it without running Git; error exits are not
remembered.

**A push the shell spells.** `classifyCommand` and `mayPush` read a push only when the words are
literally `git` and `push`. `globbedGitPush` finds the rest: a program word the shell can turn into
`git` (`gi?`, zsh `=git`) or a subcommand it can turn into `push` (`pus?`, `pu[s]h`, zsh
`pu(sh|ll)`, `^pull`), as `mayExpandTo` matches them. It reads the raw text, because the command
readers split a zsh glob group at its parenthesis and drop which part of a word was quoted.

- `unquotedShellText` takes the quoting away. Quoted text stays joined to its word, with each glob or
  shell metacharacter turned into a plain `x` (`"pu"[s]h` globs, `'pus?'` does not, `'-C'` stays an
  option). `$'…'` is decoded (`\x73` is `s`), and a `$(…)` inside double quotes stays code.
- Heredoc bodies are read apart from the code after them, so an apostrophe in a body cannot hide
  that code. A body a script reader runs (`sh <<EOF`) is read as code; a body the shell expands is
  read only for its `$(…)` and backticks.
- Commands end at newlines, `;`, `&`, `|`, command and process substitutions (`$(…)`, `<(…)`, zsh
  `=(…)`), function definitions, and case patterns. `${IFS}` splits a word, and a literal
  `git push` it splits out counts; an operator form such as `${IFS:0:0}` is read both as a split
  and as any text.
- A brace list (a `{` with a comma at its own level before a later `}`, or left open; `${…}` is no
  list, nor is `get("a",{})` in interpreter code) as the program or behind a runner is refused
  outright, whatever it holds: it can spell any command (`{git,push}`,
  `{git,$(echo push)}`), and expanding it exactly leaves gaps (a word cap, a substitution, a
  parameter). An agent's ordinary commands never start with one; lists in arguments
  (`cp f{,.bak}`) are read as before. A zsh null glob
  (`x*(N)`) between git and `push` counts as a word that may vanish. A redirect's target is not a
  word (`>log gi? push`, `>'@' gi? push`, `{fd}>log gi? push`).
- A spelled git word counts only as the program or right after a program that runs its arguments
  (`COMMAND_RUNNERS`: `xargs -n 1`, `timeout 5`, `flock <file>`, `coproc`, `setsid`, `find -exec`), so
  `ls src/* lib/*` is not a push. A literal `git` counts anywhere except in what an inert program
  such as `echo` prints. A spelled git word behind a program that is not in `COMMAND_RUNNERS` is not
  found.

What `globbedGitPush` finds is denied: `decide` names the spelled words ("the shell can turn `git pus?`
into one"), and `scanPushes` counts it as an unread push. The quick keyword gate in `decide` sends a
command holding a glob character or a word starting with `=` to the full check when `globbedGitPush`
finds one, reading it as written, with each quoted or parenthesized string as a command of its own,
and with the quotes deleted, so a script string such as `sh -c 'git pus?'` or
`sh -c "git 'pu'[s]h"` gets there too. In those rewritten readings a brace list may be data
(`print("{a,b}")`), so only one whose letters can form `git` in order, or that holds a glob, `$`,
backtick, or `=`, is refused. A heredoc body's `\$(…)` is text, not a substitution. `scanPushes` runs
it on nested scripts and on quoted words a script may run (`echo 'gi? push' | sh`).

Words a program other than a shell reads are read strictly. When `readsWordsAsCode` finds such a
reader (`PATTERN_READERS`: `awk`, `sed`, `grep`, `jq`, and an interpreter's inline-code option such
as `python3 -c` or `node -e`) and `mayRunShellText` finds nothing that runs shell text (a shell, a
script or command runner, `env -S`, a program from a variable or a path, process substitution, an
interpreter reading a script), `globbedGitPush` runs in `'strict'` mode: `mayExpandTo` then needs at
least one literal letter of `git` and of `push` in a place that matches them (letters in a bracket
count, a flat brace list is read as its alternatives, and a leading `^` matches nothing on its own).
That keeps `awk '/^## Non-goals/'` and `grep -E '^[a-z]+:'` from being read as spelled pushes, while
`[g][i][t] [p][u][s][h] | bash` and `{g,}i{t,} {p,}ush | bash` still read under the loose rule.

Four refusals replace asks. A delete whose path starts with a variable the guard cannot read
(`classifyDelete`) is denied where it would ask, in a protected checkout or outside the sandbox, with
`refuseVariableDelete`'s fix: write the path out, or use `roborepo scratch <name> --fresh`. A heredoc
body that unbalances the quotes in a command that could push, delete, or merge is denied with
`refuseHeredocBody`'s fix: write the file with the file tool. `decide` applies that refusal after
the push refusals, so one found in the same command keeps its own reason. Only the guarded-command check
(`classifyPolicyApply`) comes later.

The other two send the agent to a form that needs no approval, so an ask would only make the user wait:

- **A guarded RoboRepo command in the wrong shape** (`refuseCallShape`, described under Merged permission
  files). The guard cannot tell a call that runs the command from one that only mentions it, so the
  reason covers both.
- **A bypassed `rm`, `rmdir`, or `unlink` in the session's own checkout.** Inside the sandbox the same
  delete needs no prompt. The target must belong to the checkout that holds `sessionCwd`, found as the
  nearest checkout and not by path prefix, so a nested sibling worktree still asks. The checkout's root,
  `.git`, a folder holding a nested checkout, a request with no session folder, and deletes whose targets
  the guard cannot see (`find -delete`, `xargs rm`) ask as before. A nested checkout is found at any depth
  when Git lists it as a worktree of the same repository, and at most two folders down when it is a
  separate clone. In a delete with mixed targets, the ask wins. Nothing new is allowed, so a misread target costs a retry, not a file.

**Merged permission files.** `classifyPolicyApply` guards `roborepo update`, `roborepo delivery
post-merge`, and `roborepo web` (`POLICY_GUARDED_COMMANDS`; for `web` it reads `launchedCommands`,
so `web stop` and a mention do not count). On every such call whose record names a repository,
`mergedPolicyProblem` runs `modules/forge/policy-evidence.mjs` from the hook snapshot to read
`origin`; only when files under `POLICY_ENTRIES` differ from `applied-policy.json` does it also ask
the forge's `defaultBranchFiles` for the default branch's file list. The call runs when every policy
path on disk matches that list by Git blob id, the two sets of paths are equal, no file is a link on
either side, and `origin` still names the recorded repository. Anything else asks: a missing record,
a different origin, a failed or truncated answer. An `--accept-repo` update always asks and names
both repositories.

A call longer than 32K characters (`POLICY_READ_MAX_CHARS`) that holds a guarded command's words
is refused before any of the readings below runs, since each costs time in the call's size and the edit
scripts agents were measured writing are a few thousand characters.

Two more rules apply when the call may run the guarded command, and a call that breaks one is
refused in every harness, after the other refusals so that theirs keep their reasons: `unsharedCompanion` lets `update`
and `web` share a call only with a `cd`, an output redirect, and a `head`, `tail`, `cat`, or `grep`
reading the output, naming the companion it finds (a command on another line is named by its words),
and a call whose words hold a `$`, backtick, backslash, or glob outside single quotes is refused, since
the hook cannot read the options they become.

The call may run it when any of these holds:

- a command it launches runs `roborepo` and holds the verb after it, skipping option words, as
  `runsWords` reads them. `roborepo` runs when it is the program, follows a launcher such as
  `find -exec`, `env`, or `npm exec`, or sits in a package runner's call. A verb word the shell
  fills in, such as `$(… echo update)` or `${X:-update}`, matches any verb;
- a line defines an alias, a function, a git or gh alias (`alias.x`, `gh alias set`), a hashed name
  (`hash -p`), or a `trap` action outside quotes;
- a shell reader could run shell text, per `mayRunShellText` without its interpreter clause;
- an interpreter's script could start a process;
- on a call that spans lines (heredoc bodies included), it runs any program outside the shapes
  agents were measured using (`runsUnjudgedProgram`), such as `npm test`, `less`, `ssh host`, or
  `at now <<< '…'`.

The judged shapes are `roborepo` itself; `cd`, `ls`, `echo`, `grep`, `head`, `tail`, and a few more
that run nothing; `rg` without `--pre` or `--hostname-bin`; `cat` and `tee`; `git add`, `commit`,
`status`, `diff`, `log`, or `show` with no git-wide option such as `-C` or `--exec-path`; `gh pr` or
`gh issue` with `create`, `edit`, `comment`, or `view`; and interpreters, sed, and awk, whose code the
hook reads. An assignment or wrapper before a program, such as `GIT_EDITOR='…' git commit` or `env`,
makes it unjudged. So does any word the shell rewrites first, which can become an option the shapes
never see. `shellRewritesWords` reads the call once, left to right, and counts:

- a `$` or backtick outside single quotes;
- a backslash outside quotes;
- a glob or brace expansion outside quotes (`rg ${HOME/*/--pre=./x.sh}`, `rg {--pre=./x.sh,x}`);
- a quote left open;
- whitespace outside quotes other than a space, tab, or newline, such as `\r`, which the program
  check would take for a blank (it splits words only where the shell does, at a space, tab,
  newline, or `;&|()`);
- a `#` that is not at the start or right after a space, tab, or newline, or that comes while more
  unquoted `(` than `)` have been read, which zsh can read as part of a glob such as `<->#(N)` or `(
  #x|zz)` and both shells read as arithmetic in `(( #x ))`.

These rules read the call through `policyReading`, which places each heredoc body by its reader. A
body fed to a shell or a runner such as `xargs`, a body piped onward, and a body written to a file
while the call runs any shell reader are shell text. A body fed to a program the hook does not know
(`ssh host <<EOF`, `uv run python - <<EOF`) or to an interpreter that runs other code (`python3
tool.py <<EOF`), a body the shell expands (its `$(…)` runs inside single quotes too), and, while the
call runs an interpreter, a body with an unquoted delimiter whose variables the shell fills in
(`$C`), is code the hook cannot read, which counts as running the command. A body an interpreter
reads as its script, or written to a file while the call runs an interpreter (a script may load
another file the call wrote), is that interpreter's script. Any other body is data. An interpreter
fed a heredoc and a later `<` reads that file, not the body. An interpreter that runs a file counts
as unread code even when a heredoc in the call wrote it: another command, or an earlier call that
left a folder or a read-only file at that path, can change what the file holds when it runs. A call
whose bodies cannot be paired with their commands, such as an unclosed heredoc, counts as one that
runs the command.

An interpreter's script (a heredoc body, `-c`/`-e` inline code, a here-string) could start a process
when it holds a word from `PROCESS_CALLS` for its language: Python, Node, Perl, Ruby, awk (any of
`awk`, `gawk`, `mawk`, `nawk`), or sed (its `e` command or `s///e` flag). The words cover process
calls such as `subprocess`, `os.system`, `child_process`, `execSync`, `process.execve`, Perl's
`system`, backticks, and `qx`, awk's `system` and pipes (not the `|` of a `/…/` pattern, a string,
or `||`), Python's `multiprocessing`, `ProcessPoolExecutor`, `pipepager`, and `startfile`, and code
loaded from elsewhere such as `runpy`, `importlib`, `zipimport`, `addsitedir`, `ctypes`, `_ctypes`,
`_imp`, `__import__`, a relative `require('./…')`, Perl's `do './…'` and `eval`, and Ruby's
`require_relative` and `load`. On a call that spans lines, any Perl, sed, or awk code counts,
whatever it holds: every reading of a substitution or pattern as only data had another way to hide
code in it (`$\[…]`, `y/[/…/`, `\%…%`, `-M'5;…'`, awk's `/[/]"/`). On one line, Perl and awk code is
searched for process words (Perl's and Ruby's include an `open` with a pipe after it in the same
statement, `open(F, "ls |")`) and sed code for its `e` command or flag. A heredoc whose delimiter is
unquoted fills in `$1`, `$@`, and the other parameters too. An interpreter running a file, a module,
or a pipe (a Node `-r`/`--require` or `--import` preload, a Node option that loads a loader, config,
env, OpenSSL, or snapshot file or a snapshot or single-executable build config (`--loader`,
`--config-file`, `--env-file`, `--openssl-config`, `--snapshot-blob`, `--build-snapshot`,
`--build-snapshot-config`, `--experimental-sea-config`, `--build-sea`) or runs a package script
(`--run`), or any Ruby `-r`, alone or in a flag group such as `-wr./x` or `-T0r./x`, library names
such as `-rtime` included, runs a file first), an `awk -f` (gawk `-E`) or `sed -f` program file,
interpreter, awk, or sed code, or a here-string the shell fills in (`python3 -c "$C"`), count as
code that could start a process. Only code is searched: a code option's value, glued (`-e'…'`,
`--eval=…`) or not, or sed's and awk's first operand, never a file operand (a file named `e` is not
sed's `e` command) or another option's value such as `awk -F'|'`, `gawk -i inplace`, or `perl -Mre`.
Combined flags such as `node -pe` read the next word as the code. Python code is read three ways,
after the NFKC normalization Python applies to identifiers (a full-width `ｓystem` is `system`). Code
whose coding cookie names a codec other than UTF-8 (`# coding: utf-7`) counts as unread, since
Python decodes it before reading any word. Every import statement, one that starts a line or follows
`;` or `:` (`if 1: from os import system`), must be a plain `import m, …` or `from m import a, …` of
`pathlib`, `re`, `json`, or `textwrap` (`QUIET_PYTHON_MODULES`); any other module, or a statement
continued with `\` or `(`, counts, since the standard library reaches a process or loads code
through more modules than a word list could name (`_osx_support`, `pickle`, `logging.config`,
`cProfile`). And any `system`, `popen`, `exec`, `execv` and its kin, `execfile`, `spawn…`, `eval`,
the builtin `compile` (not `re.compile`), any dunder name but `__name__`, `__main__`, and `__file__`
(`__globals__`, `__loader__`, and `__wrapped__` reach modules no import names), a frame attribute
(`f_globals`, `tb_frame`), `_frozen_importlib…`, `help` (which imports any module by name),
`breakpoint` (which runs a `.pdbrc`), `addpackage`, or `sys`, `os`, or `posix` (which every listed
module hands out, as `pathlib.os` or `re.enum.sys`) counts wherever it sits, at a word's start after
any leading `_` (`os._execvpe`, not `my_system`), and `exec` with a trailing `_…`
(`loader.exec_module`), comments and strings included, so prose that names one counts too; a word with
a `/` after it is a folder in a path (`globals/system/rules`), not a call. A `json.py`, `re.py`,
`pathlib.py`, or `textwrap.py` in the working folder shadows the listed module, since `python3 -`
puts that folder first on the path; that script relies on the file comparison and the sandbox. When
the rules above find no other companion, the shared-call refusal names that unread code. A call that
only names the command, such as `grep -rn "roborepo update" docs`, `echo roborepo update`, `roborepo
plans show x | grep update`, a `python3 -` edit script whose text names it, or a one-line `perl -pi
-e 's/…/…/'`, gets the file comparison alone. A `python3 -` script fed on another descriptor
(`3<<'EOF'`), or whose output is piped on (`| at now`), counts as code the hook cannot read.

**Only a plain push is allowed.** `classifyPush` reads a push the way the shell and Git will (option
spellings, values, redirects, words the shell fills in) to find its denies and asks. That reading is
not trusted to allow on its own: shell grammar has more spellings than it models, and each one it
misreads would be a silent push. So `classifyCommand` also runs `notPlainPushWord` over the same words
with `splitCommands`' per-word `expands`, `redirects`, and `quoted` flags. When the push is not plain
and the reading would allow it or leave it to the harness (a redirect into a file), the push asks,
naming the first word that is not plain. A deny or ask from the reading, a failed Git read, or the
refusal for a `git -c` or environment prefix stands unchanged. `splitCommands` reads `&>` and `&>>`
as redirects that can sit mid-command, not as separators, so in `git push &>/dev/null --all origin`
the words after the redirect stay part of the push, as bash passes them to Git.

**Entries keep their paths.** Each entry is installed at the same path, with the same hook command,
label, and order as before the core existed, so Codex's hook review, keyed by command text, label,
and position, still holds. An entry finds the core beside its harness home's `hooks/` folder, or, run
from a RoboRepo checkout, in `globals/system/safeguards`.

**Fail closed.** A command hook that exits non-zero with no output lets the call through on both
harnesses: Claude treats it as a non-blocking error and continues through its normal permission
flow ([Claude hooks](https://code.claude.com/docs/en/hooks)), and Codex marks the hook failed and
continues (`codex-rs/hooks/src/events/pre_tool_use.rs`, the non-zero exit arm). So each entry
answers itself when the core is missing, cannot load, or throws: `ask` on Claude, `deny` on Codex,
for every request it is registered for, with a reason naming the folder or the error. Input the
entry cannot parse still defers, as before.

`scripts/test/safeguard-characterization-check.mjs` pins 58 hook inputs and the decision each
harness gave before the split (`scripts/test/fixtures/safeguard-characterization.json`); rerun it
with `--record` only when a decision is meant to change. `scripts/test/safeguard-entries-check.mjs`
covers the fail-closed entries and the backstop rule.

## Claude Hooks

System hooks are configured in `globals/system/hooks/claude/`, wired through the generated
`generated/claude/settings.json` under `"hooks"`. Package-owned hooks (for example telemetry's capture hooks) are authored under their
owning package (e.g. `globals/packages/<package>/hooks-claude.json`) and composed into the live
Claude hook config only when that package is enabled.

Hooks are organized below in two parts: **Part 1** covers behaviors Claude shares
in intent with Codex (the same goal, achieved with Claude's own mechanism), and
**Part 2** covers hooks that exist only on Claude because they act on tools or
protocols Codex does not have.

> Hooks are authored per-harness, not generated from a shared source. The format
> and output protocols differ enough (Claude emits JSON-control output; Codex emits
> plain text) that the handful of shared behaviors are duplicated by hand rather than
> rendered. The safeguards are the exception: the push guard and the write-scope check
> decide once in the [safeguards core](#safeguards-core), and only their entries are per-harness.

---

### Part 1 — Common (shared intent with Codex)

These cover the same goals as Codex, realized through Claude's own machinery.

#### Telemetry capture — SessionStart / PreToolUse / PostToolUse / UserPromptSubmit / Stop

When telemetry is enabled, these hook events call `roborepo telemetry capture`
and append JSON records into `~/.roborepo/telemetry`. Records are tagged with
repo and harness context (hashed, not raw conversation text) and, from the
transcript, cumulative + per-capture token usage, tool/MCP attribution, tool-result
sizes (for spike attribution — sizes only, never content), and session counts —
enough to analyze token spikes and what caused them over time. See the
[Telemetry reference](../user/reference/telemetry.md) for the record schema and the report.
Package-owned: authored at `globals/packages/telemetry/hooks-claude.json` and
composed into the live Claude hook config only when telemetry is enabled —
disabling telemetry removes these hooks.

---

### Part 2 — Claude-specific

These act on tools or output protocols that exist only on Claude.

#### Minimize Bash output — PreToolUse: Bash

**Trigger:** model attempts to call `Bash`.

Runs after the source-exploration blocker, two more commands in sequence on the
Bash chain:

- `minimize-bash-output.mjs` — normalizes the command (strips a redundant leading
  `cd <cwd> &&`, auto-allows a short list of known-safe read-only / repo-maintenance
  commands, denies `--watch`/`--verbose`/`--debug` flags (naming `roborepo delivery ci --wait` for
  `gh pr checks --watch`), and tail-pipes noisy
  `lint`/`typecheck`/`build` output) so results stay small and don't flood context.
  Each rewrite is also an approval, so it is kept narrow: a rewrite applies only when a build, lint,
  or typecheck runner is the command's program (`pnpm build`, `npx tsc`), never when one is merely
  mentioned in an argument; the read-only list refuses arguments that write a file or run a program
  (`git diff --output`, `sort -o`, a script path with `..`); and a call that asks to leave the
  sandbox (`dangerouslyDisableSandbox`) is never approved here.

#### Write guard — PreToolUse: Write|Edit

**Trigger:** model attempts to `Write` or `Edit` a file under `~/.claude` or
`~/.codex`.

Runs `write-guard.mjs`, which injects context only where it is true. Root config files
(`settings.json`, `config.toml`) are mutable machine-local copies needing the merge/export
workflow. Paths roborepo installs (rendered rules, copied hooks and safeguards, the skills
folder, and anything that resolves outside the harness home) come from this repo, so new files
belong in the repo and edits made in the home dir can be replaced by the next update or sync.
Other paths, such as session memory under `projects/`, get no reminder. `settings.local.json`
is exempt.

#### Worktree entry trust — PermissionRequest: EnterWorktree

**Trigger:** Claude is about to show a permission prompt for `EnterWorktree`.

Runs `provider/worktree-entry-trust.mjs`. Claude Code raises a hard-coded safety-check prompt for
any `EnterWorktree` target outside `<repo>/.claude/worktrees/`, and RoboRepo's worktrees live in
the repo's worktree folder instead (`~/.worktrees/<repo name>` by default). The hook reads
`tool_input.path` and `cwd`, asks the platform's `worktreeEntryDecision`
(`modules/repositories/worktree-folder.mjs`, loaded from the hook snapshot in `~/.roborepo/hook-snapshot/`),
and answers `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`
only for a registered worktree of the same repo inside that folder. For anything else, and on any
error, it prints nothing, so Claude shows its normal prompt. It never answers deny.

Why `PermissionRequest` and not `PreToolUse`: for this safety check Claude Code overrides a
`PreToolUse` allow and still prompts, and `permissions.allow` rules and `additionalDirectories`
do not lift it either. A `PermissionRequest` allow does, in headless default and auto mode and in
the desktop app (Claude Code 2.1.330). `scripts/test/worktree-entry-trust-hook-check.mjs` runs the
installed copy as a subprocess against fixture repos.

---

#### Pull request follow-up — UserPromptSubmit / Stop

`roborepo delivery follow-up --harness <id> --turn <start|end>` (package `pr-followup`) runs at both
ends of every turn in Claude, Codex, and OpenCode. The decision is in `modules/delivery/follow-up.mjs`;
each harness's `turn-end-context` adapter translates input and output.

- **After the answer.** The note is given when a turn ends, never with the message: told along with the
  message, agents followed up before they answered. `--turn start` only records, per session, whether
  the message runs a plan command, because the end of a turn does not show the message.
- **One note per message.** The session's record also says a note was given, until the user's next
  message, so a follow-up never starts another. Claude runs the message hook when a background task or
  another session wakes it too; the adapter reports those as `wake`, and they change nothing.
  With no record, as when the message hook is not trusted in Codex, the hook stays silent.
- **Only when the agent is done.** The adapter reports `busy` for a subagent's turn and a turn with
  background work still running, such as a CI wait. Codex reports no background work, so there a note can arrive while a
  background command runs. A claim during a live CI wait is refused.
- **Cheap first.** Local state decides most turns: a plan command, the branch, the remote, another
  session's live claim, and a live CI wait on the pull request it last saw. Only then does it ask the
  host, with one three-second limit, after which the process exits. It keeps the answer, a failed read
  included, for a minute.
- **One session per pull request.** A note carries a claim code, good for 30 minutes.
  `--claim <code>` renews it when the follow-up starts and exits 1 when another session has the pull
  request. It exits 2, with `Could not write the follow-up record (<code>)`, when the record or its
  lock cannot be written (`EPERM`, `EACCES`, `EROFS`), so a sandbox refusal is never read as a taken
  pull request. Its answer says again what an open plan's branch allows, since the plan can have moved
  since the note. A running `delivery next` wait holds the pull request too, as a `delivery ci --wait` does.
- **No host text.** The agent reads the note as an instruction, so it holds only RoboRepo's words, the
  pull request number, and a count.
- **Records** are one file per branch, and one per session for its last message, under
  `~/.roborepo/delivery/follow-up/`, beside the CI wait's
  records in `~/.roborepo/delivery/ci/`. Both are retention stores: 14 days, 5 MB. Sandboxed Claude
  (while `write-scope` is `allow`) and Codex shells may write both folders, and nothing else under
  `~/.roborepo` beside the scratch folder (`scripts/harnesses/delivery-records.mjs`), so a chained claim or CI wait still keeps
  its record. Another session can therefore write them, so a stored number, count, or claim code of
  the wrong form counts as absent, and no record is written through a link.
- **Any error is silent,** so a message is never blocked.

### Reference notes

#### Skill visibility

Claude documents skill invocation controls in `SKILL.md` frontmatter, including
`disable-model-invocation: true` for manual-only skills. It also has hook events
that are useful around skill workflows:

- `UserPromptExpansion` fires when a user-typed slash command expands, including
  direct skill or command invocation.
- `PreToolUse` can observe tool calls, including model-driven skill/tool paths
  where exposed by the harness.
- `MessageDisplay` can alter displayed assistant text, but does not change the
  transcript or what Claude sees.

The documented hook payloads are useful for observability and command guardrails,
but should not be treated as a portable source of truth for "which skills
auto-loaded" unless a specific skill-load event or field is available.

## Codex Hooks

Core scripts live in `globals/harnesses/codex/hooks/`. Their hook definitions and native review
labels are authored in `globals/harnesses/codex/hooks-codex.json`;
`scripts/build/render-agent-permissions.mjs` renders `generated/codex/hooks.json` from that source.
Codex’s adapter reconciles `statusMessage` in place for matching event/command pairs, preserving
commands, positions, and all other handler fields. Labels participate in native approval hashes. Package-owned hooks (telemetry's capture
hooks) are authored under their owning package
(`globals/packages/<package>/hooks-codex.json`) and composed into the live Codex hook config only
when that package is enabled.

Hooks are organized below in two parts: **Part 1** covers behaviors Codex shares
in intent with Claude (the same goal, achieved with Codex's own mechanism), and
**Part 2** covers what is specific to Codex — including the things Codex handles
*outside* of hooks.

> Hooks are authored per-harness, not generated from a shared source. The format
> and output protocols differ enough (Codex emits plain text with a `statusMessage`;
> Claude emits JSON-control output) that the handful of shared behaviors are
> duplicated by hand rather than rendered. The safeguards are the exception: see the
> [safeguards core](#safeguards-core).

---

### Part 1 — Common (shared intent with Claude)

These cover the same goals as Claude, realized through Codex's own machinery.

#### Telemetry capture — SessionStart / PreToolUse / PostToolUse / UserPromptSubmit / Stop

When telemetry is enabled, these hook events call `roborepo telemetry capture`
and append JSON records into `~/.roborepo/telemetry`. Records are tagged with
repo and harness context (hashed, not raw conversation text) and, from the
transcript, cumulative + per-capture token usage, tool/MCP attribution, tool-result
sizes (for spike attribution — sizes only, never content), and session counts —
enough to analyze token spikes and what caused them over time. See the
[Telemetry reference](../user/reference/telemetry.md) for the record schema and the report.
Package-owned: authored at `globals/packages/telemetry/hooks-codex.json` and
composed into the live Codex hook config only when telemetry is enabled —
disabling telemetry removes these hooks.

---

### Part 2 — Codex-specific

#### Shell-output minimization — PreToolUse (shell tools)

Codex **does** minimize shell output via a PreToolUse hook, parallel to Claude's
`minimize-bash-output.mjs`. `globals/harnesses/codex/hooks/minimize-bash-output.mjs` acts on
Codex's shell tool (`exec_command` / `shell` / `local_shell`): it appends
a filter that keeps the last 120 lines, marks a trim, and exits with the command's own status
to noisy build/lint/typecheck commands, forces
`tsc --pretty false`, and denies `--watch`/`--verbose`/`--debug` flags, with the same pointer as
Claude's for `gh pr checks --watch`. Codex
PreToolUse hooks support the same `hookSpecificOutput { permissionDecision,
updatedInput }` protocol as Claude (verified against the Codex wire schema) and
receive the same `tool_name` / `tool_input` fields, so the rewrite/deny logic is
shared in intent with the Claude hook.

This was added after telemetry showed uncapped Codex shell output was the dominant
token cost (~22.8M tok of shell results vs ~49K on Claude, where this minimization
already ran).

#### Command permissions — PreToolUse and PermissionRequest (shell tools)

`globals/harnesses/codex/hooks/permission-check.mjs` combines native command approval with the
branch guard. It accepts desktop `Bash`/`command` and `exec_command`/`cmd` payloads. The manifest
and personal command overrides supply its command buckets. Native rules render the same sources
as `allow`, `prompt`, or `forbidden`; a missing manifest produces a hook denial.

| Event | Response |
| --- | --- |
| `PreToolUse` | Emits deny for classified forbidden commands; emits nothing for allow and ask entries |
| `PermissionRequest` | Approves a verified generic push, or a guarded RoboRepo command (below); denies classified forbidden requests; otherwise defers |

A guarded command is one plain `roborepo` call (only bare words, no chain, quote, variable, or
redirect) whose behavior is `allow` and listed in `HOOK_APPROVED_BEHAVIORS` (`plan-store-commands`,
`plan-lifecycle`, `guarded-delivery`), with no ask or deny rule of the person's matching it, not
`roborepo plans repair`, and no folder flag (`--worktree-root`, `--repo-name`). The hook then approves it only
when `guardedCommandScope` (`modules/repositories/command-approval.mjs`, loaded from the hook
snapshot) accepts the command's folder (the input's `cwd`, and `tool_input.workdir` when given)
against the session's folder (the hook's own working directory), and `~/.codex/config.toml` trusts
the repo's primary checkout. Any doubt, a missing module included, defers to Codex, which asks the
user. `codex-guarded-approval-check.mjs` runs the hook against throwaway repos;
`codex-hook-folders-check.mjs` confirms on a real Codex binary which folders Codex passes.

A generic `git push` delegates to the sibling `protected-branch-push.mjs` process using the
original payload and `--report-allow`, whichever bucket `push-code` is in: `ask` by default, or `allow` under an agent
identity (`agentIdentityBucket`). An allow that skipped the guard would cover a push to a protected
branch or one that names its own transport program (`--receive-pack`, `--exec`). The guard also
withholds its allow when the repository's own Git config (local or worktree scope) names a program
the push would run: `remote.<name>.receivepack` or `uploadpack`, `core.sshCommand`, `core.gitProxy`,
`core.alternateRefsCommand`, `core.askPass`, a credential helper, a `protocol.*.allow` entry, or a helper push
address such as `ext::`. Claude then asks and Codex denies; the same keys in your global config
change nothing. A repository that sets one of them locally on purpose (a per-repo deploy key through
`core.sshCommand`) prompts on every agent push. It denies a push that lands in a
repository on this machine, whose own receiving hooks would run outside the sandbox: any address of
the remote (`git ls-remote --get-url`, which applies `insteadOf`, and every push URL from
`git remote get-url --push --all`) that is a path, a `file:` URL, or a Windows drive path. A plain
word Git only echoed back counts only when a folder `<word>` or `<word>.git` exists, the rule
`localRemoteRefusal` in `modules/repositories/git-exec.mjs` uses for RoboRepo's own transfers. The
guard does not inspect the receiving repository: which one Git opens, what it runs, and where its refs
land depend on too many settings to read for certain. The denial sends the agent to a script file
instead (`refuseLocalPush`), which runs inside the sandbox with that repository's hooks. A push the
guard cannot read, or that shares its command with Git setup, is denied the same way (`refusePush`),
naming the plain `git push` it can check. A bare
`git push` picks its remote in Git's order: `branch.<b>.pushRemote`, `remote.pushDefault`,
`branch.<b>.remote`, the only remote when there is exactly one, then `origin`. Only explicit allow/deny results are accepted; missing, failed, timed-out,
or inconclusive results deny that matched push. Chained non-push commands cannot inherit approval.
Other matching ask rules preserve confirmation, and any matching deny wins over allow or ask.

Hook matching uses whitespace-tokenized prefixes; native rules additionally parse supported shell
chains. Neither is a general shell interpreter. A routine allow from `PreToolUse` does not cause
this hook to approve filesystem or network escalation at `PermissionRequest`.

Codex does not support `PreToolUse.permissionDecision = "ask"`, nor `"allow"` without an
`updatedInput` rewrite (Codex 0.174.0): it reports the hook as failed and ignores the answer. So
Codex's hooks answer a PreToolUse call only with a deny or a rewrite: `permission-check.mjs` leaves
allowed commands to the native `allow` rules, and Codex's copy of `protected-branch-push.mjs`
prints nothing for a verified push unless run with `--report-allow`.
`scripts/test/codex-pretooluse-output-check.mjs` fails on any other answer.
The integration therefore uses native `prompt` rules and the documented approval-event response
shape. The new event handler needs native hook trust after installation. See
[Codex hooks](https://learn.chatgpt.com/docs/hooks) for the protocol and
[Permissions on Codex](../user/reference/codex-hooks.md#permissions-on-codex) for reviewer settings
and the outstanding live desktop verification limits.

#### Available events

Codex documents support for `SessionStart`, `PreToolUse`, `PermissionRequest`,
`PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`,
`SubagentStop`, and `Stop` events. Matchers are not honored by every event;
`UserPromptSubmit` and `Stop` ignore matcher values. Current repo config uses
`SessionStart`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, and `Stop` when
telemetry is enabled.

---

### Reference notes

#### Skill visibility

Codex hook payloads include useful session, prompt, tool, and stop data, but the
documented event payloads do not expose a stable list of skills implicitly loaded
for a turn. Use hooks for prompt/tool/stop guardrails, not as the source of truth
for "which skills auto-loaded" until Codex exposes explicit skill-load metadata.

**Skill-reference observation is a narrower claim, and it is built.** It reports
which reference *files* a session read — not which skills auto-loaded — by
watching `PostToolUse` for reads under a skill root. The Codex adapter lives at
`globals/packages/skill-visibility/hooks/codex/skill-reference-observer.mjs` and
is wired through that package's `hooks-codex.json`.

It recognizes two payload shapes, both found by live smoke testing:

| Shape | Recognized when | Example |
| --- | --- | --- |
| Direct file read | `tool_input.file_path` names a file under a skill root | `{"tool_input":{"file_path":"~/.codex/skills/<skill>/references/<ref>.md"}}` |
| Shell read | `tool_name` is `exec_command`/`shell`/`local_shell` and `tool_input.cmd`/`.command` is a **string** matching `sed -n <range> <file>` | `sed -n 1,40p ~/.codex/skills/<skill>/references/<ref>.md` |

Skill roots searched: `~/.codex/skills` and `<state root>/skills`.

Only `sed -n` is treated as a reference read. `cat`, `head`, and friends are
deliberately not matched — the narrow allowlist is what keeps an arbitrary shell
command containing a skill path from being counted as a read. A matched read
emits one `additionalContext` line:

```text
[skill-visibility] observed reference read: <skill>/<reference>
```

**Live emission waits on Codex.** As of Codex 0.140.0, neither the exec nor the
interactive TUI runtime dispatches configured `PostToolUse` hooks after shell
tool calls, even though the event and its output schema are documented. The
adapter emits correctly when a payload is fed to it directly, so nothing on the
RoboRepo side is outstanding; the gap is upstream dispatch. Claude's equivalent
adapter runs live today, so a session's reported reference tally reflects Claude
reads and will silently under-report Codex ones until Codex delivers the event.

#### Session permissions

Agent permission policy is authored in `manifests/inventory/agent-permissions.json` as a
flat list of **behaviors** — named (`write-files`, `delete-files`, `go-online`,
`commit-code`, `push-code`) or arbitrary (any other command) — each independently
`deny`/`ask`/`allow`. There is no profile-bundle concept anymore (a prior design with
`readonly`/`interactive`/`workspace`/`networked` presets was replaced with this flat
model). Personal overrides live in `~/.roborepo/command-overrides.json`, layered on top
of the manifest at render time so `roborepo update` never wipes a personal choice.
Rendered/checked with:

```sh
roborepo config permissions --render
roborepo config permissions --check
```

Edit behaviors and arbitrary commands via the web portal (`roborepo web`) — the only
place per-command overrides are editable; `roborepo package manage`'s Permissions step offers
the 5 named behaviors as a direct toggle, `roborepo config status` is read-only.

The renderer writes the generated permission block in `generated/codex/config.toml`
(`approval_policy`, `sandbox_mode`, `network_access` — derived from the `write-files`
and `go-online` behaviors, and from whether any behavior Codex renders is `ask`), the generated shell
prefix rules in `generated/codex/rules/roborepo.rules`, and Claude
`permissions.allow` / `permissions.deny` / `permissions.ask` plus the shell `sandbox` key in
`generated/claude/settings.json`.

Command behaviors and arbitrary entries map to Codex `forbidden`, `allow`, and `prompt` rules,
and Claude's `deny`, `allow`, and `ask` arrays. An ask entry also selects Codex's `on-request`
approval policy. The block states `approvals_reviewer = "user"` unless the user's config sets a
top-level value, which is kept above the block, once.
The verified push exception uses the approval-event hook described above.

RoboRepo's Codex rules install as `~/.codex/rules/roborepo.rules`, a `managed_copy` row with the
`owned` flag (`manifests/platform/manifest.tsv`). Only RoboRepo writes that file, so every install
and `roborepo update` rewrites it from `generated/codex/rules/roborepo.rules` with no collision
prompt, staging, or backup, and uninstall and `roborepo harness withdraw codex` remove it even if it
no longer matches the repo. `~/.codex/rules/default.rules` belongs to Codex and the user: the Codex
CLI appends "always allow this command" rules there when a user approves a prompt. Codex loads every
`*.rules` file in `rules/` (checked on Codex 0.166.0: a malformed second file stops `codex exec`
with a parse error naming it; a `.bak` file is not read), and the most restrictive decision wins
(`forbidden` > `prompt` > `allow`), so a user allow in `default.rules` cannot weaken RoboRepo's
`forbidden` or `prompt` rules. The cost is that a personal allow for a command RoboRepo prompts on
has no effect; personal overrides go in `~/.roborepo/command-overrides.json`.

Earlier installs copied RoboRepo's rules into `default.rules`. The Codex install step
(`scripts/cli/codex-rules-migration.mjs`, called from `install-harness.sh`, the bundle apply path in
`presets.mjs`, and `install-windows.ps1`) removes every line of `default.rules` that also appears in
the generated rules, keeps the rest, and first copies the original to
`~/.roborepo/backups/codex-rules/default.rules.<timestamp>`. A file that held only RoboRepo's rules
is left empty. Lines are matched by their trimmed text, so a user approval identical to a RoboRepo
rule is removed too; it stays in the backup, and while RoboRepo ships that rule `roborepo.rules`
still applies it. An install that linked `~/.codex/rules` itself into the checkout has that link
replaced with a real directory before the owned file is written, and uninstall or withdraw removes
the link rather than deleting through it.

`~/.codex/config.toml` is similar: it is an active local root config file, not a
symlink, and can diverge the same way. Existing machines need the root config merge/export
workflow before new baseline session defaults appear in active Codex sessions.

## OpenCode Plugin

OpenCode 2 runs hooks only as in-process plugins, so RoboRepo ships one:
`globals/harnesses/opencode/plugin/` (`index.mjs` wires OpenCode's plugin API into
`roborepo-plugin.mjs`, which holds the logic), installed to `~/.config/opencode/roborepo/plugin/`
with the safeguards core beside it in `roborepo/safeguards/`, the agent git hooks in
`roborepo/git-hooks/`, and the hooks sidecar `roborepo/hooks.json`. `opencode.json` lists it as
`{ "package": "./roborepo/plugin", "options": { ... } }`. Packages' config patches fill `options.env`;
the permission render fills the rest (`opencodePluginOptions`).

| OpenCode event | What the plugin does |
| --- | --- |
| `tool.execute.before` | Records the call id and tool, for `external_directory`; runs sidecar `PreToolUse` hooks |
| `shell.create.before` | Adds `options.env` to the shell; runs sidecar `ShellRewrite` hooks (the minimizer) with `Bash` input and applies `updatedInput.command`, or stops the command on a `deny`; swaps `shell` for a wrapper that hides secret files (below); records the command and folder for the permission check that follows |
| `permission.evaluate` `shell` | The core's push decision on the whole command, then the guarded-request conditions below |
| `permission.evaluate` `read`, `edit` | Only refuses: a file a denied row names (by its real path, so a link does not pass), a core `deny` or `ask`, and a write the core leaves alone inside the repo or a worktree it may write in (`opencode.json(c)`, `.opencode/`, `.git/`, also through a link), an edit of an existing secret file (an edit shows its text, a patch can move it), and a change to the repo's or such a worktree's own folder. A core `allow` means "inside the repo", not permission, so an ask OpenCode or the person set stands |
| `permission.evaluate` `external_directory` | Each folder as one core request, a read for the `read`, `glob`, and `grep` tools and a write otherwise (or when the call is unknown). A write may land in any registered worktree of the session's repo inside its worktree folder: the plugin sets `writesInWorktrees`, and `bridge-child.mjs` answers it with `worktreeEntryDecision` from the hook snapshot. Moving the session there raises the same request. Shell deletes stay inside the session's own checkout. A `*` resource is denied unless `repo-write-boundary` is `allow` |
| `permission.evaluate` `grep` | Refuses a search of one secret file or folder |
| `tool.execute.after` | Drops matches in secret files from a `grep` result; sidecar `PostToolUse` hooks |
| `session.prompt` | On a session's first prompt: repo instructions, then sidecar `SessionStart`. Every prompt: sidecar `UserPromptSubmit`; a returned `sessionTitle` is applied with `session.update` |
| `session.experimental.idle` | Sidecar `Stop` (not for background sessions), told about running background shells and a child session. Returned `additionalContext` continues the turn through `session.synthetic`, or is logged where the release has no such call |

**Raise rules.** The plugin never answers `ask`: it cannot tell a person from an unattended
`opencode run --auto`, which approves any ask a policy does not require. It never loosens a
`deny`. The core runs through `bridgeDecision` with `acceptsAsk: false` and `env` set to the shell
variables, so a core `ask` is a `deny` and the bot check reads the agent shell's variables.

| Core answers | Plugin answers |
| --- | --- |
| `deny`, or `ask` | `deny`, on any request |
| `allow` or `defer` | On a guarded request (a command of the `push-code`, `post-to-github`, or `delete-files` row while the person has it at `ask`, or outside-repo access), `allow` only when its condition holds, else `deny`, even where a saved "always allow" made OpenCode's own answer `allow`. On any other shell request, `allow` for a core `allow` and nothing for `defer` |

| Guarded request | Condition for `allow` |
| --- | --- |
| `git push` | The core allowed it (a verified push with `core.hooksPath` pointing at `roborepo/git-hooks` in the shell variables) |
| `gh` writes (`post-to-github`) | The shell variables carry the identity package's full set: `GIT_CONFIG_KEY_1=include.path` and its value, `GH_CONFIG_DIR`, and empty `GH_TOKEN` and `GITHUB_TOKEN`. The command itself names none of them and is a plain `gh …` |
| `rm`, `git rm` | Every path can be placed exactly (`delete-targets.mjs`) and lands, links followed, inside the repo the session works in or a temporary location. A word the shell still has to expand (`$HOME`, `{a,b}`, a pattern anywhere but the last part) is refused. So is the repo's own folder, a folder that holds it, and anything in its `.git`. The command is a plain `rm …`, `/bin/rm …`, or `git rm …` |
| Any of these beside another command | Never, except `cd` beside a push or `gh`; a delete after a `cd` is refused, because its paths move |

**Other spellings.** OpenCode matches its rules on a command's text, so `\rm`, `sudo -n rm`, or
`command gh api` passes them. The plugin therefore finds guarded commands, and those of denied rows
(`options.deniedCommands`), with the core's own reader: `readShellCommand` in `push-guard.mjs`, which sees
through quotes, wrappers, options before the verb, substitutions, `sh -c`, here-strings, and text echoed into
a shell.

**Where the checks run.** Work whose time grows with what an agent sends runs in a child process
(`checks-child.mjs`, started through the bridge's `runNodeScript` under the same time limit), never in
OpenCode's process, where synchronous code cannot be stopped and would stall every session the service runs:

- for a shell command, beside the core's decision: reading what it runs, the secret-name check, and placing
  delete paths (`shell-checks.mjs`);
- following the links in the paths of read, edit, and search requests and of search results (a deep folder
  with a link to itself repeats the walk for each part);
- on Linux, the list of secret files bubblewrap covers, which walks the whole repo for each shell (a repo with
  more than 10,000 of them starts no shell);
- reading the repo instruction files. An agent can link one to `.env`, hard link a secret, swap links or folders
  (the repo folder included) while it is read, or swap it for a pipe, which would block a read. So no path name is
  trusted: the child enters the repo folder once, which holds that folder however names change, and asks the
  system where the entered folder is, which must be the repo's location and hold `.git` (a link swapped in before
  entering leads elsewhere and is refused; a real folder with `.git` moved into the repo's place is read as the
  repo, which returns only what the agent put there, and the secret globs still test where it is); follows links in each path by hand, refusing one that leads out of the repo;
  and opens the result relative to that folder with the system confirming no link was swapped in
  (`O_NOFOLLOW_ANY` on macOS, the open file's path from `/proc` on Linux). The path as written, and the entered
  folder's location plus the opened path, must match no secret glob, and the file must have exactly one name
  on disk and be a regular file of at most 1 MB. Windows has no such confirmation from Node, so there the opened
  path must still lead to the open file after the open; a folder swapped between those steps is not caught,
  though making the links it needs takes rights an agent seldom has.

When a child fails or does not finish in time, a request is denied, a search result is withheld, a shell it was
wrapping does not start, and instruction files are left out. What stays in OpenCode's process is bounded by
size: a file path longer than 4096 characters is refused unchecked, globs match without backtracking, and
matching sub-commands to started shells has a fixed work limit. A denied command is refused in any
spelling it sees, and a guarded `gh` write or delete in any but a plain one, also inside `find -exec` or `xargs`.
It reads text as well as text can be read, so some spelling always passes. Examples: a script file, an alias,
a program name held in a variable, code for another interpreter (`python3 -c`), and text a program computes
for a shell (`base64 -d … | sh`).

**Secret files.** `secret-files.mjs` keeps the files of denied `Read` rows (`options.deniedFiles.read`,
`secretFolders`) out of agent shells. OpenCode builds a shell's arguments from the shell's file name and
runs its permission check on the command text, so the plugin changes only `event.shell`, to a wrapper
with the same file name in `roborepo/shells/<hash>/`, and the check still sees the command as written.

| `method` | Wrapper | Notes |
| --- | --- | --- |
| `sandbox-exec` | A Seatbelt profile: allow everything, deny `file-read-data`, `file-write-unlink`, and `file-link` on these files | Seatbelt checks a rename as an unlink, so both are denied, except to `/bin/rm`. Parents of credential folders cannot be moved, and neither they nor any folder above can be cloned (`file-clone`), which would copy the credentials without reading them. `/usr/bin/ssh` alone may read `~/.ssh`, in every command |
| `bwrap` | `--dev-bind / /`, `--tmpfs` over credential folders, `/dev/null` over each secret file in the outermost repo around the command, listed at each command | bubblewrap covers paths, not patterns |
| `names` | None | The fallback: `namedSecret` refuses a command whose text names such a file. It runs in the shell-check child, since each word costs lookups on disk |

Setup tries the wrapper once and records the method as `secretFiles` in `status.json`; doctor warns on
`names`. `signInProgram` recognizes a plain `git` transfer or `gh` command: alone, every word as written, and
for Git only listed options, since others (`--upload-pack`, `-c`, or any shortening) run a program. On macOS
both may read the keychain. On Linux the Git ones run without bubblewrap, where `ssh` refuses its config.
`publicFiles` re-allows certificate bundles the `*.pem` pattern hides. OpenCode runs ripgrep itself, outside
any agent shell, so `grep` results are filtered afterwards, without saying that anything was dropped: a
count would let an agent guess a secret piece by piece. A result of an unknown shape is withheld.
`scripts/test/opencode-secret-files-check.mjs` runs real shells against dummy secrets where it can.

**Own rules.** `own-rules.mjs` tells RoboRepo's `permissions` and `policies` entries from the person's by
hashes in `options.renderedRules`. A merge adds a hash only for a rule it takes from the baseline. OpenCode applies the last match in both lists, so the person's
`permissions` go last, and RoboRepo's `policies`, which are all denies, go last.

**Failures.** A safeguards folder that cannot load, a core that crashes, runs past its limit, or
prints no decision, and a throw inside `permission.evaluate` all deny. A sidecar hook that cannot
start, times out (10 s), or prints nothing readable is skipped: those hooks guard nothing.

**Repo instructions.** With project config off OpenCode loads no repo `AGENTS.md` or `CLAUDE.md`.
On a session's first prompt the plugin reads, in each folder from the repo root down to the
session's folder, `AGENTS.md` or else `CLAUDE.md` (never a link out of the repo), and adds each with
`session.instructions.entry.put({ sessionID, key, value })`, nearest folder last. The key is `roborepo-` and the path, lower-cased with other characters as `-`, since OpenCode accepts only `^[a-z0-9][a-z0-9._-]*$`.
That API is experimental: setup records in `roborepo/status.json` whether it exists, and doctor
warns when it does not.

The core runs in the first `node` on OpenCode's `PATH`, because OpenCode is a compiled Bun binary whose
own executable cannot run it; with no `node` there, every checked call is denied.

`scripts/test/opencode-plugin-check.mjs` drives the plugin against a stub host and the real core.

## Codex native names and contextual help

Codex hook fragments keep native names and approval explanations beside their definitions.
Every shipped command hook has a readable `statusMessage` starting with `RoboRepo: `.
The fragment’s `_descriptions` map keys each explanation by that exact native name. Core
metadata lives inside `globals/harnesses/codex/hooks-codex.json`’s `hooks` map; package metadata
lives beside the event arrays in its `hooks-codex.json` fragment.

The existing underscore-key convention keeps this source-only metadata out of native merges.
The core renderer also strips underscore keys from its generated baseline. Changing an
explanation therefore leaves native hook definitions unchanged. Changing `statusMessage`
changes the definition Codex approves; reapplying updates that label in place but requires the
user to review its new approval hash.

`fragmentHooks` in `scripts/harnesses/hook-readiness.mjs` carries `name` and `description`
with each expected event/command pair. Readiness preserves those fields alongside the owning
package and observed state. The portal builds **Why?** from those actual hook records, including
partial pending sets, instead of choosing a generic core or package explanation.
`scripts/test/core-hook-wiring-check.mjs` requires unique native names and matching descriptions
for shipped core, active-package, and archived-package Codex hook fragments, and rejects orphaned
descriptions. This check runs in the CI gate.

## Agent git hooks and the repository pre-push hook

Agent shells set `core.hooksPath` to RoboRepo's agent hooks (`~/.claude/git-hooks`,
`~/.codex/git-hooks`, or `~/.config/opencode/roborepo/git-hooks`, from `globals/system/git-hooks/`) in git's `command` config scope. An agent
hook runs its own check, if it has one, then calls `roborepo_chain_hook`
(`globals/system/git-hooks/chain.sh`). The
chain resolves the repository's own hooks directory from `core.hooksPath` in every scope except
`command`, falling back to `<git-common-dir>/hooks`, and `exec`s that directory's hook of the same
name, so the repository hook's exit status decides the operation.

Claude runs agent `git push`, `pull`, `fetch`, `checkout` and `switch` outside its sandbox
(`excludedCommands`), and the repository's hooks, with every file they call, live where the agent
edits. So for the ten hooks those commands fire (`pre-push`, `pre-merge-commit`,
`prepare-commit-msg`, `commit-msg`, `post-merge`, `pre-rebase`, `post-checkout`, `post-commit`,
`post-rewrite`, `pre-auto-gc`), the chain runs the repository's hook only when all of these hold:

| Check | Why |
| --- | --- |
| The real path of the Git common directory is a line of `roborepo-trusted-git-hooks` beside the agent hooks folder (`~/.claude/roborepo-trusted-git-hooks`, `~/.config/opencode/roborepo/roborepo-trusted-git-hooks`) | `roborepo git trust` writes it, outside the sandbox and behind a prompt; agents cannot write a harness home. One entry covers every worktree |
| The checkout's top level is a `worktree` entry of `git worktree list --porcelain -z` (real paths compared), and neither side holds a newline | A `.git` file or link can name any Git directory; Git builds that list only from the common directory and each worktree's own record |
| The top level is outside the folders every session's sandbox may write: `/tmp`, `/private/tmp`, `/var/folders`, `/private/var/folders`, `<home>/.roborepo/scratch`, `<home>/Library/Application Support/Claude/side-session-notes`, `<home>/.roborepo/delivery/ci`, `<home>/.roborepo/delivery/follow-up` | An agent in another session could create or recreate a recorded worktree there. `agent-git-hook-trust-check.mjs` keeps the list covering the manifest's `temporaryLocations` and the delivery record folders |

`<home>` is the folder two levels above the hooks folder, with `..` applied before links are
resolved, so a linked `~/.claude` still yields the real home folder. A missing or unreadable trust
file trusts nothing. Otherwise the chain skips the hook and prints to standard error:

```text
roborepo: skipped this repository's pre-push hook (agent Git commands run it outside the sandbox).
Run `roborepo git trust` to let agents run this repository's hooks.
```

A hook cannot tell whether the command that fired it is sandboxed, so an agent `git commit` in an
untrusted repository skips `prepare-commit-msg`, `commit-msg` and `post-commit` too. `pre-commit`,
`applypatch-msg`, `pre-applypatch` and `post-applypatch` fire only for sandboxed commands and chain
as before. RoboRepo's own checks in the agent hooks run whatever the trust state. A prefixed command
(`HOME=… git pull`, `GIT_CONFIG_COUNT=0 git fetch`, `git -c core.hooksPath=… fetch`) can move or
bypass the chain, and is safe only because Claude's `excludedCommands` does not match it, so it runs
in the sandbox (measured for `git fetch` on Claude Code 2.1.309).

The checks: `pre-commit` and `pre-merge-commit` refuse a hand-made commit in the plans store
(`plans-store.sh`); `pre-merge-commit`, `pre-commit` (while `MERGE_HEAD` exists), and `pre-rebase`
refuse a merge commit on, finishing a merge on, or a rebase of, a protected branch (`protected-branch.sh`: main, master, each remote's recorded default branch, and
`ROBOREPO_PROTECTED_BRANCHES`); and `pre-push` is described next.

Branch moves have no git-hook backstop. `protected-branch-push.mjs` denies an agent `git switch`
or `git checkout` that creates and checks out a branch in the primary checkout (its
`--git-dir` and `--git-common-dir` resolve to the same folder), or that moves a checkout with a
protected branch checked out. It judges the branch the checkout starts on, before recording where
the move lands for the delete and merge guards later in the command. Git offers no hook that runs
before a checkout (`post-checkout` runs after the move), so a script or alias that switches
branches passes; the delivery rule covers intent there.

The agent `pre-push` refuses pushes to protected branches and force pushes, then pipes git's ref
lines on stdin to the chain. In this repository the chained target is `scripts/git-hooks/pre-push`,
which the installer turns on with `git config core.hooksPath scripts/git-hooks` (local scope, shared
by every linked worktree). It runs `scripts/test/pre-push-check.sh`: doctor, the docs reference check, and
`git diff --check` over each pushed ref's new commits. An agent push reaches it only once this
repository is trusted. A push from the user's own terminal runs the same hook directly, without the
agent checks. `docs/internal/testing.md` describes the check.
