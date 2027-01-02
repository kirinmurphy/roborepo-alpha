# Claude Hooks

Hooks are commands Claude Code runs at points in a session — when it starts, before a tool call,
after a tool call. RoboRepo installs a few that always run, and packages add more when you enable
them. Turn a package's hooks off by disabling the package in `/agents` or with
`roborepo package disable <id>`.

## What Runs

| Event | Hook | What it does | Installed by |
| --- | --- | --- | --- |
| SessionStart | Side-session notes cleanup | Removes folders in the Claude app's side-session notes folder that are unchanged for 14 days. Past 500 MB it also removes the oldest remaining folders, but never one changed in the last hour. The newest folder is always kept, and nothing a link points to outside the folder is removed | always |
| SessionStart | Unmanaged skills notice | Counts skills in `~/.claude/skills` and `~/.codex/skills` that RoboRepo does not manage and suggests `roborepo skill adopt <name>` | always |
| PreToolUse `Bash` | Protected-branch push | Allows a `git push` it verified lands on a feature branch; denies protected branches and force pushes; denies merges into a checkout on a protected branch and asks before a delete there (see below). Denies `roborepo update`, `roborepo web`, or `roborepo delivery post-merge` in a call it cannot check ([Commands that need their own call](#commands-that-need-their-own-call)) | always |
| PreToolUse `Bash` | Output minimizer | Trims noisy build, lint, and typecheck output; denies `--watch`, `--verbose`, and `--debug`, and points `gh pr checks --watch` to `roborepo delivery ci --wait`; auto-allows a short list of safe read-only commands, alone or piped into read-only filters such as `head` or `wc`, never with anything chained or redirected | always |
| PreToolUse `Read`, `Write`, `Edit` | Repository scope | Reads across the repository and its worktrees are quiet, and so is any access in a temporary location; writes anywhere else outside the checkout in use prompt. See [Config Control Panel](config-control-panel.md#changing-path-scopes) | always |
| PreToolUse `Write`, `Edit` | Write guard | When Claude edits under `~/.claude` or `~/.codex`, adds a reminder about which files RoboRepo manages. `settings.local.json` is exempt | always |
| PostToolUse `Read` | Skill reference observer | Tells Claude which skill reference files it just read | `skill-visibility` |
| SessionStart, PreToolUse, PostToolUse, UserPromptSubmit, Stop | Telemetry capture | Records token and tool usage locally | `telemetry`, once token tracking is enabled in the portal or CLI |
| UserPromptSubmit | Session stage title (`roborepo plans session-title --harness claude`) | When a prompt opens with a plan command for a plan it can find (or `/plan-write` for a new one) or carries a `Session title:` line, sets the session title to the stage and plan, such as `/plan-review: <plan title>`. Leaves a title you wrote yourself alone, prints nothing for other prompts, and never blocks a prompt | `plan-suite` |
| UserPromptSubmit, Stop | Pull request follow-up (`roborepo delivery follow-up --harness claude --turn start` and `--turn end`) | When Claude has answered your message and the branch's own pull request has a failed check, a conflict, a check still running, or review threads waiting for an answer, hands Claude a note, and it follows up in the same turn. The note holds only RoboRepo's words, never text from GitHub. Prints nothing otherwise: after a plan command, in a subagent, while background work runs, or when GitHub takes over three seconds. The message hook only remembers whether you ran a plan command. Turn it off with `roborepo package disable pr-followup`. See [PR follow-up](config-control-panel.md#pr-follow-up) | `pr-followup` |
| PreToolUse `Bash` | Plan skill gate (`plan-skill-gate.mjs`, then `roborepo plans skill-gate --harness claude`) | Denies a plan-store write (`roborepo plans save`, `approve`, `promote`, `start`, `submit`, `reopen`, `close`, `archive`) while a plan command loaded in the session has not had every skill its Paired Skills table marks `requires` and `Always` loaded too. The reason names the plan command and each missing skill. A `Skill` call or a typed slash command counts as a load. A session that ran no plan command, and any error, passes. The command is found after `&&`, `;`, or a pipe, in a subshell or `$(...)`, and in a script given to `sh`, `bash`, or `zsh` with `-c`; text inside quotes, a `#` comment, or a heredoc body is not a command. Limits: a plans command is not seen when a script file runs it, inside a double-quoted `$(...)`, more than three `-c` scripts deep, or on a line after a `<<` shift in shell arithmetic. Commands that do not name `roborepo plans` pass after one Node start | `plan-suite` |

## Protected Branches

Agents can push to feature branches without a prompt. They cannot push to a protected branch:
`main`, `master`, the remote's default branch, any names in the `ROBOREPO_PROTECTED_BRANCHES`
environment variable (comma-separated), and `repo-plans`, the plans store branch. They cannot
force-push to any branch.

Codex's sandbox blocks GitHub unless the [GitHub agent identity](#acting-as-a-github-bot) is on, so
without it Codex hands a feature-branch push back to you. With it, Codex pushes to feature branches
without a prompt, as the bot; the hooks still deny protected branches.

`repo-plans` changes only through `roborepo plans` commands, which run their own Git with hooks off.
So the same hooks also refuse a hand-made commit or merge commit in a checkout of `repo-plans`: the
`pre-commit` and `pre-merge-commit` hooks in the same folder stop it before it is recorded.

The permission settings leave `git push` (`push-code`) at **ask**. The protected-branch hook is
what approves a push, and only one it has checked. So `roborepo agent-run`
keeps the prompt.

For Claude, that ask renders no permission rule. Claude applies an ask rule even when a hook
approves the call, so with the rule in place every push prompted, verified or not. Without it, the
hook decides: it allows a verified feature-branch push, asks about or denies one it cannot check, and denies
`main` and force pushes, which the `rewrite-history` deny rules also block. If the hook is missing,
an unlisted `git push` still prompts in Claude's default permission mode. Setting `push-code` to
`allow` or `deny` renders those rules as usual. The GitHub agent identity does not change this for
Claude: `push-code` keeps its ask there, so Claude gains no `git push` rule and the hook still
decides. Only Codex's `git push` rule becomes allow under the identity.

Two checks enforce this in Claude, Codex, and OpenCode. Where the table says the hook asks, Codex and
OpenCode refuse:

| Check | When it runs | What it does |
| --- | --- | --- |
| Protected-branch push hook | Before the shell command runs | Allows a push it verified lands on non-protected branches, when the push is plain ([Which pushes run without a prompt](#which-pushes-run-without-a-prompt)), the whole command is pushes, and the `pre-push` hook is installed. Denies protected destinations and every force spelling (`--force` as an option, `--force-with-lease=<ref>`, `-uf`, a `+` refspec). Asks when it cannot tell: `--all`, `:`, a word the shell fills in (a `$VARIABLE`, backticks, braces, or a glob such as `mai?` or `--no-verif?`, anywhere in the push, after `--` and in an option's value too; the ask names `roborepo delivery retry-ci <run-id>` for restarting CI), `--no-verify`, an unrecorded remote default branch, or a source-only refspec under `remote.<name>.push`. A glob as an option's separate value (`-o *`) is not read as a refspec or option, but the push is not plain, so it still asks. A shortened option counts as the full one, as Git reads it: `--al` is `--all`, `--no-verif` is `--no-verify`, `--force-w` is `--force-with-lease`, and `-d` in a bundle (`-qd`) is `--delete`; a start that fits more than one option the hook checks (`--re`) asks. Denies a push to a repo in a folder on this machine (a path, a `file:` URL, or an `insteadOf` rewrite to one), whose own hooks would run outside the sandbox; the denial says to run it from a script file, which needs no approval (see below). Asks before deleting any remote branch (`--delete`, `:branch`). A redirect into a file keeps the push from being approved silently; `2>/dev/null` does not |
| Git `pre-push` hook | When git pushes | Checks the exact refs git sends, including through aliases and scripts. Refuses protected destinations and any update that is not a fast-forward. Looks up the remote's default branch from the remote when it is not recorded locally, and refuses when it cannot |

Anything else in the same command (`git push origin feat && npm publish`) keeps the hook from
approving it, so the other commands are left to the sandbox and the permission rules; a verified
feature push in such a chain still lands only where the hook checked. A push the hook cannot read
is denied, with the form that needs no approval: one with a `git -c` or environment prefix, one behind a wrapper (`env`, `command`), in
a subshell or `$(…)`, through `xargs`, or through an alias. So is a push in a script handed to a
shell (`bash -c`, `eval`, `watch`, `env -S`, a `<<<` here-string, or a heredoc piped into it), a push
whose words or folder the shell builds (`git $CMD`, `$GIT push`, `git {push,}`, `git -C $DIR push`), and a push after a command
that changes what it reads (`export`, `unset`, a `GIT_*` or `PATH` assignment, `git config`,
`git remote set-url`, `source`). A command that only mentions a push, such as `echo git push`,
`grep "git push"`, or `git log --grep push`, asks nothing, unless something in the same command could
run that text as a script (`echo git push origin main | sh`, a shell reading a file it wrote, or an
interpreter such as `python3`, `perl`, `ruby`, `node`, `awk`, or `make` anywhere in the command).
Quoted text is not a command, so a commit message such as `"guard git push; make it clearer"` asks
nothing.

A heredoc body is skipped only when it is plainly data: `cat`, `tee`, `gh`, or a `git commit`,
`git tag`, or `git notes` message read from stdin reads it, nothing pipes that command on, no part
of the command could run it as a script (a shell, even one glued to a bracket or redirect such as
`(sh)` or `bash<x`, `source`, `eval`, `xargs`, `env -S`, one of those interpreters, a path such as
`./x.sh`, a program from a variable or a substitution such as `$(which sh)`), and the shell expands
nothing in it (a quoted delimiter such as `<<'EOF'`, or no `$(…)` or backticks in the body). So a
commit message, pull request body, or written file that mentions `git push` asks nothing, and every
other body is read like the rest of the command.

A heredoc body that unbalances the quotes the hook reads, in a command that could also push, delete,
or merge (`cat > f.mjs <<'EOF'` … `node f.mjs && gh pr view 1`), is denied: the denial says to write
the file with the harness's file-writing tool, then run the rest of the command on its own.
A script fed to an interpreter or shell through a heredoc (`python3 - <<'EOF'`, `node <<EOF`,
`bash <<EOF`) is denied when its body mentions a push the hook cannot check, or unbalances the
quotes the hook reads in a command that could also push, delete, or merge. The denial says to write the script to a file in the scratch
folder and run it by path (`python3 <file>`), or to make a file edit with the Edit tool, and to keep
any push out of the script as a `git push` command of its own. A heredoc script that does neither
still runs as before. Only the command's one heredoc counts, read as the
script by an interpreter given no script path and no inline code: a body read as input
(`python3 tool.py <<EOF`, `python3 -c … <<EOF`), or a command with a second heredoc, gets the
write-the-file denial for unbalanced quotes and the general denial for a push it mentions.

A pattern a program other than a shell reads (`awk`, `sed`, `grep`, `jq`, `python3 -c`,
`node -e`) counts as a spelled push only when it holds a literal letter of `git` and of `push` where
those names would match (letters inside brackets and brace lists count), so `awk '/^## Non-goals/'`
or `grep -E '^[a-z]+:'` asks nothing. When the same command also runs a shell, `eval`, `source`,
`xargs`, or a script file, every glob or brace that could match `git` and `push` counts, as before:
`echo '[g][i][t] [p][u][s][h]' | bash` is still denied.

These denials replace prompts, so an agent restates the push instead of waiting for you:

| The push goes to | What the denial tells the agent to run |
| --- | --- |
| A hosted remote | A plain `git push <remote> <branch>` in a command of its own, after any setup. The hook checks it and a feature branch goes through |
| A throwaway repo on this machine | A script file in its scratch folder, run by path. The script stays inside the sandbox, so a hook in the receiving repo can do no more than the agent already could. For a new receiving repo, the script commits on `main`, runs `git clone --bare <work> <remote>`, then pushes a feature branch: the `pre-push` hook refuses the remote's default branch, and an empty remote, which has none to read |

The hook does not read script files. Inside one, the `pre-push` hook below still refuses protected
branches and force pushes.

A `git` or `push` word the shell can fill in is refused the same way, since the hook cannot read the
push it becomes: a glob such as `git pus?` or `gi? push` (which runs as `git push` when a file of
that name exists), a zsh glob group such as `git pu(sh|ll)`, a word split by `${IFS}` such as
`git${IFS}push`, and zsh's `=git`, which becomes the path of `git`. Any brace list used as the
command, such as `{git,push}` or `{ls,-la}`, is refused too, since it can spell any command; a
brace list in an argument (`cp f{,.bak}`) is not.

Some pushes the hook cannot see at all, so it neither asks nor allows them, and the decision falls
to the permission rules and the `pre-push` hook below:

- a push started by another program from text the command never shows, such as an existing
  script, Makefile, or npm script;
- a push on another machine through `ssh`;
- a shell function or alias defined in an earlier command;
- a glob, brace list, or `=git` used as the command behind a launcher the hook does not know, such
  as `npx {git,push}` or `uv run gi? push` (a plain `git` behind any launcher is still read);
- a subcommand that comes from a variable or file the command never spells out, such as
  `git $CMD` with no `push` anywhere in the command;
- any other form the hook does not parse.

The `pre-push` hook still refuses each of these when it would reach a protected branch or rewrite
history, unless the push passes `--no-verify`, which skips it. Only branch protection on the remote
stops such a push.

On Codex, every push the hook would ask about is denied instead, with a message to run it yourself.
Codex has been seen running commands whose hook result was ask without prompting, and a push with
`--no-verify` skips the `pre-push` hook, so an unchecked ask could reach `main`. Claude still asks.

The `pre-push` hook reaches only agent shells. RoboRepo sets `core.hooksPath` for agents through
`GIT_CONFIG_*` variables in `~/.claude/settings.json` (`env`) and `~/.codex/config.toml`
(`shell_environment_policy.set`). They point at `~/.claude/git-hooks` or `~/.codex/git-hooks`, which
install with the base configuration. Your own terminal is unaffected. Those hooks then run the
repo's own hooks (from `.git/hooks` or the repo's `core.hooksPath`). Only the common client-side
hooks are passed through: commit, merge, rebase, checkout, applypatch, push, gc and rewrite hooks.
Others, such as `reference-transaction`, do not run in agent shells.

Agent `git push`, `pull`, `fetch`, `checkout` and `switch` run outside Claude's sandbox, so the
repo hooks they can fire (`pre-push`, `pre-merge-commit`, `prepare-commit-msg`, `commit-msg`,
`post-merge`, `pre-rebase`, `post-checkout`, `post-commit`, `post-rewrite`, `pre-auto-gc`) run for
agents only in a repo you trusted with `roborepo git trust`. In an untrusted repo the agent sees
`roborepo: skipped this repository's pre-push hook` instead, and its commits skip the commit-message
hooks too; `pre-commit` still runs. One trust covers every worktree of the repo, but never a
checkout in a temporary folder (`/tmp`, the system temp folders, agent scratch). `roborepo git
untrust` reverses it and `roborepo git trusted` lists trusted repos.

Trusting a repo whose hooks, or the files they call, live in the checkout (Husky, lefthook, a
tracked hooks folder) lets an agent that edits those files run code outside the sandbox again.
Trust only repos where that is acceptable.

A push from your own terminal is never blocked. Pair this with branch protection on the remote for
a guard that does not depend on the local machine.

### Which pushes run without a prompt

The hook allows a push without a prompt only when it is plain: written so that the shell, Git, and the
hook all read it the same way. Any other push that the hook would allow, or leave to Claude's own
rules, asks instead, naming the first word that is not plain. A spelling the hook misreads then costs a
prompt, never a silent push. Denies stay denies.

| Word | Plain when |
| --- | --- |
| Every word other than a redirect | It has no quote, escape, `$`, backtick, brace, glob, parenthesis, `<`, or `>` |
| An option | Written out in full, as a word of its own: `-u`, `--set-upstream`, `-q`, `--quiet`, `-v`, `--verbose`, `-n`, `--dry-run`, `--progress`, `--no-progress`, `--follow-tags`, `--no-follow-tags`, `--atomic`, `--no-atomic`, `--porcelain` |
| A push option | `-o <value>`, `--push-option <value>`, or `--push-option=<value>`, where the value is ASCII letters, digits, and `. _ / @ : = , + -`, not starting with `-` or `=` |
| `--` | Once; every word after it is a remote or refspec |
| A remote or refspec | ASCII letters, digits, and `. _ / @ : -`, not starting with `-`. No `^` or `~`, which zsh can read as glob characters, so `HEAD~1:topic` asks |
| A redirect | A whole, unquoted redirect, with at most a single-digit descriptor and a literal target that does not start with `=`: `2>&1`, `2>/dev/null`, `> out.log`, `&>/dev/null`. The words after a redirect are still part of the push |

The pushes agents' workflows run stay plain: `git push`, `git push origin <branch>`,
`git push -u origin <branch>`, `git push origin HEAD:<branch>`, `git push -o ci.skip origin <branch>`,
and these with `2>&1` or `2>/dev/null`. A quoted push option (`-o 'title=[WIP]'`), a bundle
(`-qu`), or a shortened option (`--set-up`) asks.

### When Git is slow or fails

The hook learns which branch a push, merge, branch move, or delete involves by running Git. It tells
a Git read that has not answered after 3 seconds to stop; that counts as a timeout. When a read inside a repo fails, the hook stops the command instead of
guessing that no protected branch is involved:

| Git read | Result |
| --- | --- |
| Timed out | Read once more first, so a momentary stall passes with no change. If it times out again: denied, with a message to run the same command again, and to stop and tell you if it is refused twice. Nobody is prompted. After that the hook runs no more Git for that command, so a stall costs about 6 seconds, more when Git is slow to stop |
| Was killed | Denied, as for a second timeout |
| Failed otherwise: an unexpected error, a repo Git refuses to read (a broken config, another user's repo), output too large, or no `git` on `PATH` | Asks, quoting Git's error (Codex: denied) |

Git saying it found nothing is not a failure: a missing config key or branch, a detached `HEAD`, a
folder outside any repo, an empty `.git`, a leftover worktree folder, a bare repo, or a folder that
does not exist yet. Outside a repo a slow Git changes nothing, so a delete, merge, or branch move
there stays unprompted. A deny that needs no Git read still wins: a push naming `main`, `master`,
`repo-plans`, or a `ROBOREPO_PROTECTED_BRANCHES` name is denied, and so is anything else in the same
command that is denied, such as `gh pr merge`.

### Merges into a protected branch

Agents never merge into a protected branch, locally or on GitHub. In a checkout that has one checked
out, the hook denies `git merge`, `git pull`, `git rebase`, `git cherry-pick`, and `git am` (Claude
and Codex alike), following `cd`, `git -C`, subshells, and `sh -c` the same way as for deletes. Two
forms stay allowed because they bring in no new commits:

- a fast-forward-only update from the branch's own upstream, meaning its configured remote (`origin`
  when none is set) and its own name: `git pull --ff-only`, `git pull --ff-only origin main`,
  `git merge --ff-only origin/main`, `git merge --ff-only @{u}`;
- stopping one in progress: `--abort` or `--quit`.

A fast-forward from anything else is denied: `git merge --ff-only feature` would land the feature
branch, and `git pull --ff-only <path or URL>` another repository's history. So is one with
`--upload-pack` or `git -c`/`--config-env`, which can point the fetch at another repository under
the remote's name. The denial names the guarded commands: to bring `main` into a feature branch, run
`roborepo plans sync-base` from that branch's worktree, and to bring `main` itself up to date, run
`roborepo delivery update-main` (with `--base <branch>` for another protected branch), which agents run without approval and which only fast-forwards.

The agents' git hooks back this up, however the command reached git, such as through an alias:
`pre-merge-commit` refuses a merge commit on a protected branch, `pre-commit` refuses finishing one
(after a conflict or `--no-commit`), and `pre-rebase` refuses rebasing one. A fast-forward,
`cherry-pick`, `am`, and `merge --squash` make ordinary commits, so only the shell hook sees those.
Your own terminal is unaffected.

### Branch moves in a protected checkout

Agents leave the checkouts other sessions read and branch from where they are. The same hook denies
(in Claude, Codex, and OpenCode) two kinds of `git switch` and `git checkout`, following `cd`, `git -C`,
subshells, and `sh -c` as for deletes:

| Agent command | Where | Result |
| --- | --- | --- |
| Create and check out a branch: `switch -c`/`-C`, `checkout -b`/`-B`, `--orphan` | The primary checkout, on any branch | Denied |
| The same | A checkout on a protected branch, primary or linked | Denied |
| Move to another branch, a detached commit (`--detach`, `checkout <commit>`), or a target the hook cannot read (`-`, `@{-1}`, a variable) | A checkout on a protected branch | Denied |
| A file checkout written with `--` or a conflict side (`checkout -- <file>`, `checkout <tree-ish> -- <file>`, `checkout --ours`/`--theirs <file>`) | Anywhere | Denied with the matching `git restore [--source=<tree-ish> --staged --worktree --overlay \| --ours --overlay \| --theirs --overlay] -- <file>` command, which no approval rule covers; in a checkout on a protected branch that command still asks, as any discard there does. The `switch-branches` ask rule cannot tell these from a branch move |
| A file checkout without `--` (`checkout <tree-ish> <file>`), with `git -C`, `--patch`, or a path the shell fills in (`$FILE`, `*.txt`, `~/x`), a switch to the branch already checked out | Anywhere | Not affected |
| `git worktree add -b`, `git branch <name>` | Anywhere | Not affected: neither moves a checkout |
| Any branch move | A linked worktree on a feature branch | Not affected |

The denial names the way forward: create a worktree with `roborepo delivery worktree <branch>`,
which agents run without approval. The primary checkout is the folder whose git directory is the repository's common one;
a linked worktree's lives under `.git/worktrees/`. A deny outranks the `switch-branches` ask rule,
so you are not prompted to approve the move.

This reads the command text only. No git hook can refuse a checkout (`post-checkout` runs after the
move), so a script or alias passes; the delivery rule covers intent there.

### Deletes on a protected branch

Deleting files is allowed by default (`delete-files`), because Claude's shell sandbox keeps shell
commands inside the session's checkout and the temp folders. That still leaves the checkout itself,
which on `main` is the one you most want intact. The same hook adds that check:

| Delete target | Result |
| --- | --- |
| A temporary location (`/tmp`, `/private/tmp`, `~/.roborepo/scratch`, the Claude app's side-session notes) or `$TMPDIR` (unless the command may set `TMPDIR` itself: it names `TMPDIR` other than as `$TMPDIR` or `${TMPDIR}`, holds a `$'…'` string, runs `eval`, `source`, or `.`, or gives a command such as `export`, `read`, or `printf -v` a variable name the shell builds) | Runs, no prompt |
| The macOS per-user temp folder `/var/folders/<xx>/<id>/T`, which every app shares, even as `$TMPDIR` | Codex: temporary, as above. OpenCode: temporary when the path is written out; a delete that names `$TMPDIR` or any other variable is refused. Claude: not temporary; its sandbox refuses the delete, and outside the sandbox the hook asks |
| A checkout or worktree on a feature branch | Runs, no prompt |
| A checkout with a protected branch checked out, including its `.git` folder | Asks (Codex: denied) |
| A folder holding such a checkout up to two levels down | Asks (Codex: denied) |
| A path the shell expands | Judged by its literal part: `$TMPDIR/x` is temp, `/repo/src/*` is `/repo/src`; a word that starts with a glob (`*.log`) is judged by the folder the command runs in |
| A path that starts with a variable the hook cannot read (`rm -rf "$S"`, `rm "$f"` in a loop) | Runs in a checkout on a feature branch. Denied where it would otherwise ask (a checkout with a protected branch checked out, or outside the sandbox), with the fix: write the path out, or take an empty folder from `roborepo scratch <name> --fresh` and skip the delete |

It recognizes `rm`, `rmdir`, `unlink`, `find … -delete` or `-exec rm`, `xargs rm`, `git rm`,
`git clean -f`, `git reset --hard`, `git restore` of the working tree, and `git stash drop` or
`clear`. It finds them chained, in loops and `if` blocks, in subshells and `$(…)`, behind wrappers
such as `env`, `command`, `nohup`, `time`, and `sudo`, and inside `sh -c`. It follows `cd`, `cd -`,
`pushd`, `popd`, `~`, `$TMPDIR`, and `git -C`, and a `cd` inside `( … )` or `$(…)` ends with it. A
`cd` to any other variable or to a `$(…)` is not followed, so later deletes are judged by the folder before it,
though a `cd -` or `popd` after it still returns where the shell does. It cannot see a delete
hidden in a script, `mv` over a file, or a redirect that truncates one.

A few more rules keep a temp-looking path from reaching a protected checkout:

- Paths are followed through symlinks the way the shell walks them, so `/tmp/link/x`, `/tmp/link/`,
  and `/tmp/link/../x` are judged where they land, and so is `$TMPDIR/../x`. Deleting the link
  itself (`rm /tmp/link`) removes only the link, so it is judged as the temp folder.
- After a `cd` or `pushd` to a folder that does not exist yet, later commands are judged both there
  and in the folder before it, since the move may fail or follow a `mkdir`. Every such folder stays
  in play through further moves, `cd -`, and `popd`.
- Operands written after `find … -exec rm` or `xargs rm` count, not only where the command runs.
- A `git switch` or `git checkout` earlier in the command counts alongside the branch already
  checked out, since the switch may fail. `-b main` (or `-bmain`, `--create=main`), `--track origin/main`, and a name the hook
  cannot read (`-`, `@{-1}`, a variable) count as protected. A detached HEAD counts as no branch.
- When Claude runs a command outside its sandbox (`dangerouslyDisableSandbox`), nothing limits a
  delete to the checkout, so any delete outside the temp folders asks, with one exception. An `rm`,
  `rmdir`, or `unlink` of something inside the session's own checkout is denied instead, because the same
  delete runs inside the sandbox without a prompt. The reason says to rerun it there as its own call.
  The checkout's root (a glob directly in it, such as `*.log`, counts as the root), `.git`, a sibling
  worktree, and a folder that holds another checkout (a worktree of the same repo at any depth, or a
  separate clone at most two folders down) still ask,
  and so do `find -delete`, `xargs rm`, and Git commands that discard work, such as `git restore`.

Protected branches are the same list as for pushes. `ROBOREPO_TEMP_ROOTS` (comma-separated)
replaces the temp folder list.

The hook runs on every shell call, sandboxed or not. That matters because the desktop app was seen
running a sandboxed `rm` without the prompt its ask rule called for, while a hook's ask on a
sandboxed command did prompt.

### Commands that need their own call

`roborepo update`, `roborepo web`, and `roborepo delivery post-merge` can apply agent permission rules
and hooks. The hook compares those files once, before the shell call starts, so it can vouch only for a
call that does nothing else first.

| The call | Result |
| --- | --- |
| Shares the command with another command, a heredoc, a substitution, or a second line | Denied: run the command as its own shell call |
| Holds a word the shell fills in, so the hook cannot read the options | Denied: write the options out |
| Only mentions the command, inside a script written by a heredoc for example | Denied when the hook cannot tell it from a call that runs it: create the file with the file-writing tool, then run it by path |
| Runs the command alone while permission files differ from the merged ones | Asks |
| Runs the command alone otherwise | Runs, no prompt |

`update` and `web` may still share a call with a `cd`, a redirect to `/dev/null` or between file
descriptors (`2>&1`), or a `head`, `tail`, `cat`, or `grep` that reads their output. A redirect to any other
file is denied. For help, `roborepo help <command>` needs no exception.

## Opening Pull Requests With gh

Agents can open pull requests and read them with the GitHub CLI. The protected-branch guards only
see `git`, and `gh` talks to the GitHub API, so the permission settings sort `gh` commands by what
they can reach:

| Bucket | Commands |
| --- | --- |
| allow | `gh pr create`; read-only `gh pr view`, `pr list`, `pr status`, `pr checks`, `pr diff`, `gh run list`, `run view`, `gh repo view` |
| ask | `gh pr comment`, `pr edit`, `pr ready`, `pr review`, `pr close`, `pr reopen`, `gh issue create`, `issue comment` |
| deny | `gh pr merge`, `gh api`, `gh auth token`, `gh repo edit`, `repo delete`, `repo rename`, `gh secret`, `gh variable`, `gh release`, `gh workflow run` |

With the [GitHub agent identity](../guides/setup-and-daily-use.md#let-agents-act-as-a-github-bot)
on, two rows change: the ask commands are allowed, and `gh api` is allowed. Everything else in the
deny row stays denied, including `gh pr merge` and `gh auth token`.

The protected-branch hook also denies the deny-bucket commands in forms the prefix rules miss: with
global flags first (`gh -R owner/repo api …`), inside a subshell, `$(…)`, or backticks
(`(gh pr merge 12)`), in a script string (`sh -c '…'`, `eval …`), and behind a wrapper (`env`,
`command`, `timeout`, `xargs`). It lifts the `gh api` denial only when
all three hold: the agent identity is installed (its Git config file
`~/.roborepo/package-runtime/github-agent-identity/gitconfig` exists); the hook's own
`GH_CONFIG_DIR` is exactly the agent identity's folder, `~/.roborepo/github-agent/gh` (or, under
Codex only, unset); and the command does not change who `gh` acts as. Under Claude the variable must be set: a session started
before you ran `roborepo git github setup` has none, so its `gh` acts as you and `gh api` stays denied
until you start a new session. Codex starts its hooks without its shells' variables, so under Codex
an unset `GH_CONFIG_DIR` is accepted. If the hook inherits `GH_TOKEN`, `GITHUB_TOKEN`,
`GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, or `GH_HOST`, `gh` acts as that token's owner rather
than the bot, so `gh api` stays denied. This works only when the hook can see the variable: a Claude
hook shares the session's environment, but a Codex hook does not see a variable exported only in your
shell profile. The identity package empties `GH_TOKEN` and `GITHUB_TOKEN` in agent shells (see the list
below); keep the enterprise tokens and `GH_HOST` out of Codex's shells yourself. A command that assigns, exports, or unsets
`GH_CONFIG_DIR`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, or
`GH_HOST` anywhere in it (`=` or `+=`), or runs `gh` through `env`, keeps `gh api` denied.

The merge check reads only the operation a `gh api` call runs: its REST endpoint and, for `graphql`,
its `query` fields. An endpoint path to `pulls/<n>/merge`, `merges`, or `merge-upstream`, or a query
naming `mergePullRequest`, `enablePullRequestAutoMerge`, `enqueuePullRequest`, or `mergeBranch`,
keeps the call denied. The data a call sends (a comment `body` that mentions a merge) and the rest of
the command (an unrelated `grep merge`) do not count. Because only a literal operation can be
checked, the call also stays denied when the shell fills it in: an endpoint such as `"$EP"`, a query
with a `$` or backtick outside single quotes (`-f query="$Q"`, `query="mutation { $M }"`,
`query="$(cat q.graphql)"`), a `graphql` call with no `query` field, or a query read from a file or
stdin (`-F query=@file`, `--input`). GraphQL variables are fine in a single-quoted query
(`-f query='mutation($id: ID!) { … }'`); the hook checks the quoting of that argument itself. The bot's
write role would let it merge an approved pull request, but agents never merge a pull request
(`merge-pull-requests`): you merge it on GitHub.

Under Codex, the hook also checks that Codex hands its shells the bot's `gh`. When the hook has no
`GH_CONFIG_DIR` of its own, the user config (`~/.codex/config.toml`, or `$CODEX_HOME/config.toml`)
must set `GH_CONFIG_DIR` to the bot's folder and empty `GH_TOKEN` and `GITHUB_TOKEN` in its
`[shell_environment_policy.set]` table, as the identity package writes it. Every layer Codex can put
above that file must keep those values: each project `.codex/config.toml` from the session folder up
to `/`, every `<CODEX_HOME>/*.config.toml` profile, `[profiles.*]` tables, and
`/etc/codex/managed_config.toml`. A layer that names one of the identity variables with another
value, uses `include_only`, leaves a string open, or cannot be read keeps `gh api` denied, as does a codex home folder that
exists but cannot be listed. Codex `-c` overrides on its command line never reach a hook, so a session
started with `-c shell_environment_policy…` could give its shells another `gh`. The hook cannot check
your own command line, but while the identity is on it refuses an agent command that starts Codex
with a `-c`/`--config` override of the shell environment or of a GitHub identity variable, run
directly, behind a wrapper (`env`, `command`, `timeout`, `xargs`, `npx codex`, `npx @openai/codex`),
inside a subshell, `$(…)`, or backticks, or in a `sh -c` or `eval` string. A launch the hook cannot
read is not recognized, such as one built from a variable, an alias, or another package runner
(`npm exec`, `bunx`, `pnpm dlx`).

The workflow an agent should follow:

1. Push the branch on its own: `git push -u origin <branch>`. The protected-branch hook approves it.
2. Open the pull request as a separate command: `roborepo delivery pr-open --body-file <file>`. It
   opens a draft only once the remote branch equals the local head, and never pushes.

A push chained to anything else (`git push … && roborepo delivery pr-open …`) goes to the permission
prompt as a whole. With the identity, agents read a pull request's review threads with
`roborepo delivery review-threads list`, and answer and resolve them with
`roborepo delivery review-threads reply|resolve <thread id>`, which first check that the thread is on
this pull request. Without the identity, `gh api` is denied even for reads, so read review
comments with `gh pr view --comments`.

### Acting as a GitHub bot

Without the identity, `gh` acts with your GitHub token, so to GitHub an agent is you. These rules
are local. Add a branch ruleset on GitHub for `main` that requires a pull request, blocks force
pushes and deletion, and does not let administrators bypass it (`roborepo protect` sets this up).
That is the guard that holds if a local rule is too broad.

The optional **GitHub Agent Identity** package (`github-agent-identity`, off by default) gives agents
their own GitHub account instead. Claude, Codex, and OpenCode shells then push, open pull requests, and post as
a bot you create. The bot is a plain collaborator with write access, not an
administrator, and is not on a ruleset's bypass list, so GitHub itself rejects an agent push to
`main` and an agent merge without a person's approval. Your own terminal, `gh`, and SSH pushes keep
your identity and your bypass. `roborepo git github setup` creates it
([Setup And Daily Use](../guides/setup-and-daily-use.md#let-agents-act-as-a-github-bot)).

The package works through these settings in agent shells only:

- `GH_CONFIG_DIR` points `gh` at `~/.roborepo/github-agent/gh`, where the bot's token is stored.
- `GH_TOKEN` and `GITHUB_TOKEN` are set to empty. `gh` would use either one ahead of the stored
  login, so a token exported in your shell would otherwise make agents act as you; `gh` treats an
  empty value as unset.
- A Git config file at `~/.roborepo/package-runtime/github-agent-identity/gitconfig` (under
  `ROBOREPO_STATE_ROOT` when that is set), included by its absolute path
  through a second pair of agents' `GIT_CONFIG_*` variables that the package adds (and removes
  when it is turned off), replaces inherited credential helpers for github.com with
  `gh auth git-credential` (other hosts keep yours), and rewrites SSH remotes to HTTPS. It also makes the bot the author of agents'
  commits in repos with a github.com remote, once `roborepo git github setup` has run (Git 2.36 or later).

It also adds a short rule to the agents' instructions: when `git` or `gh` fails authentication, the
bot's token has likely expired, so the agent stops and asks you to rerun `roborepo git github setup`.

## When a Safeguard Is Missing

Some permission defaults are safe only because a safeguard backs them: `git push` needs no rule
because the protected-branch hook checks where each push lands, and `rm` is allowed because the
shell sandbox bounds it. A harness that lacks the safeguard gets a stricter setting instead, without
you changing anything:

| Harness lacks | Rendered for that harness |
| --- | --- |
| The protected-branch hook, or RoboRepo's environment for its agent shells | Pushing code asks; the GitHub bot does not loosen pushing, posting, or `gh api` |
| The protected-branch hook | Merging pull requests and rewriting history ask, even if you allowed them |
| An OS sandbox, including Claude's own with Shell sandbox set to deny | Deleting files asks |

A rule never gets looser this way, and a rule you set stricter stays as you set it. Where a harness
cannot ask, it denies instead. Each tightened row says which harness and why in `roborepo config
status`, onboarding, and the Permissions panel in `/agents`. Claude and Codex lose nothing to this on
RoboRepo's defaults; the one change you may see is Delete files asking after you turn Claude's shell
sandbox off.

If the protected-branch hook or the repository-scope hook cannot load the shared safeguards files
it runs (`~/.claude/safeguards/`), or fails, it asks instead of staying silent: a hook that crashes
lets the call through. Run `roborepo update` to restore the files.

## When Installed Hooks Run

Claude Code has no per-hook approval like Codex's. Instead, an interactive session holds every hook
from settings files, including your user settings, until you accept workspace trust for that
folder. A `-p` or SDK session treats the folder as trusted. So RoboRepo can confirm a Claude hook is
installed and configured, but not that a session in an untrusted folder will run it; package status
says "configured" for that reason. See Claude Code's
[hooks reference](https://code.claude.com/docs/en/hooks#workspace-trust).

See [Hooks Internals](../../internal/hooks-internals.md) for script locations and protocol detail.
