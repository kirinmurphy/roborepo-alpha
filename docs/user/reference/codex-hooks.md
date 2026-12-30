# Codex Hooks

Hooks are commands Codex runs at points in a session — when it starts, before a tool call, after a
tool call. RoboRepo installs a few core hooks with the `hooks` bundle, and packages add more when you
enable them.
Turn a package's hooks off by disabling the package in `/agents` or with
`roborepo package disable <id>`.

## Trusting RoboRepo's Hooks

Codex runs a non-managed hook only after you review and trust its exact definition. Enabling a
package installs its hooks but does not grant that trust, and RoboRepo never grants it for you or
records a trust decision.

On a CLI-only installation, Codex prompts for pending hook approval when you start it. Review
there, or reopen `/hooks` later. RoboRepo does not repeat that prompt with a portal approval
banner, one-time offer, or post-change terminal instructions. Readiness still reports pending
hooks in package status, the API, and explicit `roborepo doctor --installed` diagnostics.

When the desktop app is detected, RoboRepo provides approval guidance after package changes,
core hook installation, or updates:

- Home and Settings update their normal notice. Agents shows one inline card per pending
  hook set; **Later** closes it. A page with a normal notice shows that notice alone.
- Follow the ordered desktop steps. **Set up via CLI** provides the terminal alternative in a
  tooltip. RoboRepo commands also print the review next step when hooks await approval.

RoboRepo detects available interfaces, not which interface you are actively using. When both are
available, desktop guidance remains visible. The desktop app's bundled CLI supplies its terminal
fallback. Where a launch action is offered, it opens only after a click and only on macOS;
elsewhere, copy the command and run it in a terminal.

In Codex's review:

1. Trust only the RoboRepo hooks you recognize. Leave unrelated hooks alone instead of choosing
   **Trust all**.
2. For desktop guidance, return to the portal to see only what remains pending, or the resolved
   message. CLI-only approval does not add a portal completion banner.
3. Start a new Codex session. Running sessions do not pick up newly trusted hooks.

Desktop review is available under **Settings → Hooks**. Trust is stored in `~/.codex/config.toml`,
which the desktop app and CLI share; trusting in either applies to both.

Codex keys trust by a hook's position in `~/.codex/hooks.json`. RoboRepo adds a package's Codex
hooks, and its own core hooks, after the existing ones, so a change leaves the hooks you already
trusted where they were. Removing hooks (disabling a package, or removing the `hooks` bundle) moves
the hooks after them at the same event, and Codex asks you to review those again.

## Checking Hook Readiness

Settings and Home show a notice for RoboRepo hooks that need attention, one per kind of
problem, each with its own remedy. CLI-only pending approval is handled by Codex startup; missing,
disabled, and unknown hooks still produce portal notices. `roborepo doctor --installed` prints findings as
`hint:` lines. Neither changes Codex's trust decisions.

| State | Meaning | What to do |
| --- | --- | --- |
| Active | Installed, trusted, and turned on | Nothing |
| Needs review | Installed, but Codex has not trusted this exact definition (`untrusted` or `modified`) | Follow the review steps above |
| Turned off | Trusted but disabled in Codex | Turn the hooks back on in Codex's **Settings → Hooks**, or `/hooks` in the CLI |
| Missing | These hooks are absent from `~/.codex/hooks.json`; install them before reviewing them | A package's hooks: turn the package off and back on in `/agents`. Core hooks: **Install hooks**, or `roborepo bundle apply hooks` |
| Unknown | Codex could not be asked | Check that Codex is installed and has been opened at least once |

RoboRepo asks Codex directly (through `codex app-server`), so the notice reflects what Codex will
actually run rather than what the file contains. Hooks Codex lists that RoboRepo did not install
never appear in the notice or the offer.

Core hooks come with the optional `hooks` bundle, chosen during onboarding or with
`roborepo bundle apply hooks`. They install beside package hooks that are already there, and
readiness expects them only once you have chosen that bundle.

If core hooks are missing, click **Install hooks** in the notice. The local server runs the same
bundle installer as `roborepo bundle apply hooks`, for all available harnesses, then refreshes
status. Installation does not launch Codex or grant trust.

With desktop detected, the four setup steps remain visible while approval is pending. The completed
installation step has a green check and strikethrough. **Why?** explains the pending hooks;
**View Hook Details** names their events and purposes. **Set up via CLI** provides the terminal
alternative. Package hooks use the same checklist independently of the core Hooks bundle, and
mixed core/package sets share one checklist with pending counts and owners.

On CLI-only installs, the missing-hook notice includes installation and native CLI review steps
without a duplicate **Set up via CLI** tooltip. Once installation leaves only pending approval,
the notice disappears: Codex handles that approval at startup. Other readiness problems remain
visible. **Check again** is available when there is no install or launch action, including when
Codex cannot report its status. Returning to the page refreshes status after external changes.

The native ChatGPT desktop review uses each command hook’s `statusMessage` as its label.
Every shipped RoboRepo Codex hook has a native name, including package hooks. **Why?** uses
the name and contextual explanation recorded beside that hook’s definition. The core definitions
provide these four labels:

| Event | Native review label |
| --- | --- |
| `SessionStart` | RoboRepo: unmanaged skills check |
| `PreToolUse` | RoboRepo: protected branch push |
| `PreToolUse` | RoboRepo: command permissions |
| `PreToolUse` | RoboRepo: concise command output |

If an existing desktop review dialog still shows numbered titles after an update, open
**Settings → Hooks**, select **Reload hooks**, and reopen the review dialog.

These are four core hooks under two event types. Packages such as Telemetry install separate
hooks with their own names and contextual help. Adding or changing a label changes the definition
Codex approves, so it can require review again. Reapplying the Hooks bundle updates labels in
place while preserving commands, handler positions, and unrelated hooks.

## What Runs

| Event | Hook | What it does | Installed by |
| --- | --- | --- | --- |
| SessionStart | Unmanaged skills notice | Counts skills in `~/.claude/skills` and `~/.codex/skills` that RoboRepo does not manage and suggests `roborepo skill adopt <name>` | core (`hooks` bundle) |
| PreToolUse (shell) | Protected-branch push | Lets through a `git push` it verified lands on a feature branch; denies protected branches and any force push, backed by a git `pre-push` hook. Refuses `roborepo update`, `roborepo web`, and `roborepo delivery post-merge` while the permission files differ from the last update and are not exactly the recorded GitHub repo's default branch, so a merged change installs without you. Denies every push it cannot verify (`--no-verify`, `--all`, a `$VARIABLE`, an unrecorded remote default branch) or that is not plain (a quoted word, a bundle such as `-qu`, a shortened option; see [Which pushes run without a prompt](claude-hooks.md#which-pushes-run-without-a-prompt)), where Claude would ask. Denies a push, merge, branch move, or delete in a repo whose Git read failed, or timed out again after its one retry, since it cannot tell the branch ([When Git is slow or fails](claude-hooks.md#when-git-is-slow-or-fails)). Denies merges into a checkout that has a protected branch checked out, as Claude does, and deletes there, where Claude would ask. Denies moving such a checkout to another branch or commit, and creating and checking out a branch in the primary checkout, as Claude does; the denial names `roborepo delivery worktree`, and a script or alias passes it. If it cannot load the shared safeguards files it runs (`~/.codex/safeguards/`), or fails, it denies every shell command instead of staying silent, since Codex runs a command whose hook crashed; `roborepo update` restores the files. As for Claude: a file checkout with `--` or `--ours`/`--theirs` is denied with the matching `git restore` command; a script fed to an interpreter through a heredoc whose body mentions an unreadable push is denied with a run-it-from-a-file fix; a heredoc body that unbalances the quotes in a command that could push, delete, or merge is denied with a write-the-file fix; a delete through a variable the hook cannot read is denied with the `roborepo scratch <name> --fresh` fix; and a push into a repo on this machine, or one the hook cannot read, is denied with the form that needs no approval. See [Protected Branches](claude-hooks.md#protected-branches) | core (`hooks` bundle) |
| PreToolUse (shell) | Command permissions | Applies your permission settings' `deny` bucket to shell commands by their leading words; `allow` and `ask` reach Codex through its native rules. An `allow` covers a single command only: a command with `;`, `&&`, `\|`, a redirection, or `$(...)` keeps Codex's own approval (see below) | core (`hooks` bundle) |
| PermissionRequest (shell) | Verified command approval | Approves a push only after the branch guard verifies it lands on a feature branch. Approves a guarded RoboRepo plan or delivery command (such as `roborepo plans save` or `roborepo delivery commit`) when it is one plain command, runs in the trusted repo the session is in or one of its worktrees, that repo's worktree folder is inside `~/.worktrees` or the one you confirmed on Home, and none of your own ask or deny settings covers it. Never approves `roborepo plans repair`, raw `git`, or a command with a folder flag. Leaves every other confirmation to Codex | core (`hooks` bundle) |
| PreToolUse (shell) | Output minimizer | Keeps the last 120 lines of noisy build, lint, and typecheck commands, with a marker when lines were cut and the command's own exit status, forces `tsc --pretty false`, and denies `--watch`, `--verbose`, and `--debug`, pointing `gh pr checks --watch` to `roborepo delivery ci --wait`. Leaves chained, piped, or redirected commands unchanged, since a rewrite also approves the command | core (`hooks` bundle) |
| PostToolUse | Skill reference observer | Tells Codex which skill reference files it just read. Codex does not yet deliver this event after shell reads, so Codex reads are under-counted | `skill-visibility` |
| SessionStart, PreToolUse, PostToolUse, UserPromptSubmit, Stop | Telemetry capture | Records token and tool usage locally | `telemetry`, once token tracking is enabled in the portal or CLI |
| PreToolUse (shell) | Plan skill gate | Denies a plan-store write while a plan command loaded in the session has not had its always-required skills loaded, as on Claude (see [Claude Hooks](claude-hooks.md#what-runs)). Codex has no skill tool, so a skill counts as loaded when a person picks it by name (`$<name>`) or when any earlier tool call names its `skills/<name>/SKILL.md` path | `plan-suite` |
| UserPromptSubmit, Stop | Pull request follow-up | Once Codex has answered your message, hands it a note when the branch's pull request needs attention, as on Claude (see [Claude Hooks](claude-hooks.md#what-runs)). Codex does not tell the hook about background work. Turn it off with `roborepo package disable pr-followup`. Like every hook here, Codex runs them only once you [trust them](#trusting-roborepos-hooks) | `pr-followup` |

Codex has no write guard.

## Permissions On Codex

Your permission settings (see [Config Control Panel](config-control-panel.md#permissions)) reach
Codex through command rules and hooks:

| Bucket | How Codex enforces it |
| --- | --- |
| `allow` | Native `allow` command rule; ordinary commands retain their existing access |
| `deny` | Native `forbidden` command rule plus matching hook denials |
| `ask` | Native `prompt` command rule; the permission hook defers to Codex's approval flow |

A single generic feature-branch push is the exception to confirmation: the approval hook delegates to
the protected-branch guard. Protected branches, force pushes, unverified push targets, and a push to
a repo in a folder on this machine (whose own hooks would run) remain blocked. The repo hooks that
push, pull, fetch, checkout and switch can fire run for agents only in a repo trusted with
`roborepo git trust`, as for Claude; a repo's `pre-commit` hook still runs either way. A matching personal ask rule keeps the confirmation, including
a rule for the exact `git push` prefix. Chained pushes defer to native approval so later commands retain
their own restrictions. If the guard is missing or inconclusive for a matched generic push,
the permission hook denies it.

Codex's sandbox blocks GitHub by default, so Codex cannot push, and it hands pushes back to you.
With the optional [GitHub Agent Identity](claude-hooks.md#acting-as-a-github-bot) package on, the
sandbox opens network access for `github.com` and `api.github.com` only. Codex ends a running
command that asks for any other host, so the package also sets `GH_TELEMETRY` to `false` in Codex's
shells: otherwise `gh` occasionally sends a usage report to `cafe.github.com`. Codex's sandbox denies
`*.pem` files, so `roborepo git github setup` copies the system CA bundle to
`~/.roborepo/github-agent/ca-bundle.crt` and points Git at the copy; `roborepo doctor` warns when
the copy goes stale after a system update. Codex then pushes feature branches as the bot without a prompt (the hooks still
deny protected branches), and the `gh` rules follow the identity as for Claude: `gh api` and the
posting commands (`gh pr comment`, `pr edit`, `pr ready`, `pr review`, `pr close`, `pr reopen`,
`gh issue create`, `issue comment`) are allowed; `gh pr merge`, `gh auth token`, and
repo, secret, variable, release, and workflow commands stay denied. Without it, those commands
keep their usual buckets and `gh api` is denied. `~/.codex/rules/roborepo.rules` is rendered for
the identity's state whenever permissions render, and the permission hook applies the same buckets
when the package's Git config file `~/.roborepo/package-runtime/github-agent-identity/gitconfig`
exists. The protected-branch hook lifts its `gh api` denial under the
[conditions described for Claude](claude-hooks.md#opening-pull-requests-with-gh), with two
differences for Codex. Its hooks start without the shells' variables, so an unset `GH_CONFIG_DIR` in
the hook is accepted. In exchange, every Codex config layer must keep the bot: the user config sets
the bot's `GH_CONFIG_DIR` and empty `GH_TOKEN` and `GITHUB_TOKEN`, and no project
`.codex/config.toml` up to `/`, `<CODEX_HOME>/*.config.toml` profile, `[profiles.*]` table, or
`/etc/codex/managed_config.toml` changes them or sets `include_only`. A layer the hook cannot read
keeps `gh api` denied. A `-c` override on Codex's command line is not visible to hooks and is not
checked. Only the call's endpoint and GraphQL `query` are checked for a merge, and one the shell
fills in (`"$EP"`, a double-quoted `$` query) stays denied.

Human versus automatic review is a separate [Codex setting](https://learn.chatgpt.com/docs/sandboxing).
With `approvals_reviewer = "user"`, native approval requests go to the person; with `auto_review`,
eligible requests go to the reviewer agent. RoboRepo writes `user` when your config has no such
line, because Codex's own default can be the reviewer agent; a value you set yourself is kept. With
`user`, an unattended Codex session waits at each request until you answer. An unmatched command
falls through to Codex's own approval policy; `on-request` does not mean every command prompts.

**Verification limit:** the native rules and hook responses are covered separately. Actual desktop
Approve/Cancel, execution inside versus outside the workspace, and automatic-review behavior still
need end-to-end verification. Policy-engine acceptance alone does not prove a prompt appeared.
Complex shell expressions can fall outside native prefix matching; these are command-prefix
controls, not a guarantee that every possible way to perform the same action is intercepted.
See [native rule matching](https://learn.chatgpt.com/docs/agent-configuration/rules).

After installing updated rules, restart Codex and review the new **Verified command approval** hook
through Codex's hook review flow. Until that hook is trusted, matching pushes and guarded commands
still enter the normal approval flow.

Codex keeps each repo's `.git` read-only inside its sandbox, so a guarded RoboRepo command that
writes Git data stops first with "Blocked by the Codex sandbox. Nothing was changed." and a `Next:`
line. When the line names the agent, the agent reruns the command with escalation and the hook
approves it, with no update per repo. RoboRepo renders no "allow" rule for these commands, because
Codex ignores an escalation request for a command an allow rule covers. For the same reason, remove
any "always allow" line in `~/.codex/rules/default.rules` that covers one: `roborepo doctor` and the
blocked message name it. Do not use this unverified integration as evidence that desktop confirmation
is complete.

RoboRepo's command rules live in `~/.codex/rules/roborepo.rules`. RoboRepo owns that file and
rewrites it on every `roborepo update`, so edits to it do not last. Codex keeps your own approvals in
`~/.codex/rules/default.rules`: approving "always allow this command" in a session appends a rule
there, and RoboRepo never changes those lines. Codex reads both files and applies the most
restrictive match, so an allow in `default.rules` cannot override a command RoboRepo forbids or
prompts on. To change how RoboRepo treats a command, use `~/.roborepo/command-overrides.json`.

If an older install copied RoboRepo's rules into `default.rules`, `roborepo update` removes those
lines, keeps the ones you added, and saves the original under `~/.roborepo/backups/codex-rules/`.
A line you added that is identical to one of RoboRepo's rules is removed as well; the backup keeps it.

`~/.codex/config.toml` is a live file that Codex itself can change. Once it differs from RoboRepo's
version, `roborepo update` leaves it alone unless you choose `--on-conflict overwrite`.
`roborepo config root inspect` reports when it has drifted.

See [Hooks Internals](../../internal/hooks-internals.md) for script locations and protocol detail.

### Native credential boundary

Credential protection uses the selected native filesystem profile in `config.toml`. When
`read-secrets` resolves to `deny`, it denies reads and writes to known credential paths in
both writable and read-only profiles. `.env.example` and `.env.sample` remain readable.
This enforcement does not depend on hook trust or command classification. The command hook still
classifies commands; it does not scan shell text for secrets.

A separately escalated process needs its own boundary assessment. Existing sessions and higher
configuration layers may select different permissions. Start a fresh session and verify its
selected profile before relying on the boundary. The measured coverage is macOS Codex CLI
`0.163.0-alpha.11.2` sandboxed commands and descendants; product file tools, desktop sessions,
browser, MCP, Linux, Windows, and unrestricted execution remain unverified. See
[credential verification](../../internal/testing.md#codex-credential-verification) for controls.
