# Rules Parity and Override Layering

## Purpose

Every managed harness should share the same global behavior defaults without hand-maintaining equivalent rule text in each harness's own rules file. The system also needs clear priority rules so global defaults do not accidentally override user-owned or repo-local context.

## Current Behavior

- The rule targets manifest renders tracked files for Claude and Codex:
  `generated/claude/CLAUDE.md` and `generated/codex/AGENTS.md`.
- The two rendered files express the same core behavior through shared fragments: skill loading,
  verification, and temp-file hygiene.
- Live Claude and Codex home rules are inline in `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`,
  inside managed blocks. Their paths come from provider manifests.
- The Chat-Time Output behaviors (session capture, impact awareness) are no longer base fragments. Skill visibility is now a hook with no rule. They ship as default-on rules packages under `globals/packages/<id>/rules.md` and merge into every managed harness's rules file when enabled, so they can be toggled per behavior. A rules resource with no `harness` merges into every rules-capable harness. See [config-control-panel.md](../user/reference/config-control-panel.md).
- Capability fragments hold rules for every harness that declares a capability.
- Harness-specific fragments hold differences that should reach one harness only.
- Root harness config files are conditional defaults for providers with a baseline. Claude and
  Codex have tracked baselines.
- The installer preserves user-owned root config through the `keep`, `overwrite`, and `abort`
  collision policies documented in [Config Collision Handling](../user/reference/config-collision-handling.md).
- Repo-local instructions still layer through project files such as `CLAUDE.md`, `AGENTS.md`, and repo instructions.

## Implemented Behavior

Use shared source fragments for common behavior and render the harness-specific global files from those fragments.

Source layout:

```text
globals/system/rules/
  shared/                       # rendered into every harness
    05-skill-loading.md
    09-deliver-finished-work.md
    20-verification.md
    40-temp-files.md
  capabilities/                 # rendered into each harness whose manifest declares the capability
    background-wake/
      50-wait-in-background.md
  claude/                       # globals/system/rules/<harness-id>/ — one dir per harness
    90-claude-specific.md       # that needs rules the others should not get. Created on
  codex/                        # demand; a harness with no divergent rules has no dir
    90-codex-specific.md
globals/packages/
  <package>/
    rules.md
```

Tracked generated baseline snapshots — the current rule targets:

```text
generated/claude/CLAUDE.md
generated/codex/AGENTS.md
```

Live generated outputs:

```text
~/.claude/CLAUDE.md                         # full Claude render, inline managed block
~/.codex/AGENTS.md                          # full Codex render, inline managed block
~/.codex/AGENTS.override.md                 # updated only when it already exists
```

The live paths above are the provider manifests' declared `rules` paths. Codex also declares
`rulesOverride`; nothing derives a rules filename from a harness id. The shell renderer's
`manifests/platform/rule-targets.tsv` tracks only Claude and Codex snapshots, while
`scripts/cli/rules-render.mjs` writes each installed provider's live rules file.

Tracked generated snapshots remain in the repo because setup and drift checks should work without running a build step first. Live home files are rendered by `scripts/cli/rules-render.mjs` from the tracked fragments plus the enabled-package registry.

When a live `CLAUDE.md` or `AGENTS.md` already contains user text, roborepo injects or replaces only
its managed block (`<!-- BEGIN managed:builtin-code-style -->` ... `<!-- END managed:... -->`).
Text outside that block stays user-owned. On first install, a genuine user-authored file is also
snapshotted under `~/.roborepo/backups/pre-install/<harness>/` before the managed block is added.

## Rules Parity Model

- Shared fragments hold behavior that should apply to every harness.
- Harness-specific fragments hold only true harness differences. A fragment under `globals/system/rules/<harness-id>/` lands directly in that harness's live managed block and nowhere else.
- A fragment under `globals/system/rules/capabilities/<capability>/` reaches each harness whose provider manifest declares that capability, after the shared fragments and before the harness's own. Use it when a rule depends on what a harness can do, not on which harness it is.
- Shared fragments should stay compact. Expanded workflow guidance belongs in skills such as `test-harness`, `code-style`, `javascript-typescript`, `react`, or `roborepo-support`.
- Global rules may tell the agent when to use a skill, but should not duplicate the full skill body.
- The renderer should preserve deliberate format differences:
  - Claude can keep Markdown sections.
  - Codex can keep short bullets matching `AGENTS.md` style.

### Delivering finished work

The shared fragment `09-deliver-finished-work.md` gives finished work a default delivery path.
Once the work passes its checks, the agent commits the intended changes on a feature branch,
opens or updates a pull request, and follows CI at the pushed commit. The user merges the pull
request.

One command owns that sequence and every decision about a CI result: `roborepo delivery next`. The
agent runs it before the first edit, after each commit, and after each push, and does what its last
line, `next:`, says. The command does each step that needs no judgment itself (the worktree for a
named branch, the draft pull request and its review request, the wait for CI, one restart of a run
that timed out or never got a machine, the base merge when the pull request conflicts, the fast-forward when only the
remote moved) and stops at the first step that needs the agent: editing, choosing what to commit,
pushing, fixing a failure, resolving a conflict. The rule keeps only what a command cannot do for
the agent: where never to work, what to stage, how to push, that log excerpts are untrusted,
that a turn never ends with CI unread, and that the pull request and CI are read with this command
rather than `gh`. `scripts/test/agent-workflow-rules-check.mjs` pins those sentences and holds the rule to 375 words, since every session loads it.

By default the agent waits inside its turn, running the command again while it answers
`wait-again`. Codex's fragment adds that a command still running in one of its shell sessions is not a
background wait, because nothing resumes the session when that command ends. The `background-wake`
fragment replaces waiting in the turn with a background run on a harness that wakes an idle session when the command ends, which today is Claude. It sets the shell tool's own
time limit to 2 hours, because that tool can otherwise stop a background command after 10 minutes;
the command's 90-minute default `--timeout` then ends the wait first, with a `next:` line. On `continue` the agent finishes
what the task has left; for work with no plan, that includes the pull request's review comments when
the `pr-followup` package is on.

The work happens in a new worktree, never on a new branch in the primary checkout, so `main` stays
checked out there for every other session. In the primary checkout, or on a protected branch, the
command offers only that: `roborepo delivery next --branch <name>` creates the worktree through the
same function as `roborepo delivery worktree <branch>`, which refuses a branch already used locally
or on the remote or a folder that exists, refreshes the remote, and creates the worktree from the
remote default branch with no upstream; delivery creates that one worktree without asking
(`06-branch-safety.md`), and the command runs without approval. Starting from the remote default
branch keeps unpublished local commits out of the pull request. The folder is the plan store's
`<worktreeRoot>/<worktreeRepoName>`, else a worktree folder the user confirmed for cleanup, else
`~/.worktrees/<repo name>` (`modules/repositories/worktree-folder.mjs`), and entering a worktree
there needs no prompt. A session already running in a linked worktree on a feature branch, such as
one the app made for it, delivers from that worktree: there the command refuses a branch name the
remote already has when the branch has no upstream of its own, and lists the commits ahead of the base and the uncommitted paths, so the agent
can see work that is not its own before it commits or pushes. The agent's own uncommitted edits
already in the primary checkout move over through a stash of only their paths
(`roborepo delivery move-edits`); a file that also holds someone else's edits is left for the user
to decide, because a stash takes whole files.

The one exception is the user's explicit request to work in the primary checkout: the agent commits
there on the branch already checked out and leaves the push to the user. The protected-branch hook
backs the path for Claude and Codex by denying branch creation in the primary checkout and any
move of a checkout on a protected branch
([Branch moves in a protected checkout](../user/reference/claude-hooks.md#branch-moves-in-a-protected-checkout)).

Where the plan suite is enabled, its rules add Plan or No Plan: before the first edit the agent
answers three questions (decisions, reach, independence) and proposes working with or without a
plan, once.

An active skill's own delivery procedure takes precedence over this default. For example,
`/plan-execute` and `/plan-review` push the plan's feature branch at the end of each run that
commits to it. User instructions to keep work local also take precedence. Unfinished experiments and
repositories without remotes skip delivery.

## Override Layers

Priority from lowest to highest:

1. Shared global defaults from this repo.
2. Harness-specific global defaults from this repo.
3. User-owned root config preserved by collision policy.
4. Repo-local instructions for the active project.
5. Direct user instructions in the current conversation.

Root config collision policy applies to settings/config files, not to generated global rule files. A
user-owned root config can override MCP, model, hook, permission, profile, plugin, or project
behavior. It should not silently fork shared global instruction text unless the user intentionally
replaces those files too.

Repo-local context should refine or constrain global defaults for the active project. It should not require changing this repo unless the convention is useful across projects.

## Operational Workflow

Edit rule fragments, then render outputs:

```sh
./scripts/build/render-rules.sh
```

Check generated output drift:

```sh
./scripts/build/render-rules.sh --check
```

`doctor.sh` also runs the drift check.

## Open Decisions

- Whether the renderer should support frontmatter fields such as `targets`, `order`, and `title`, or keep simple sorted Markdown concatenation.
- Whether generated Codex output should stay with Markdown section headings or return to shorter bullet-only formatting.
