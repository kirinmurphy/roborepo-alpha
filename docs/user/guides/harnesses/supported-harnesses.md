# Supported Harnesses

Read this to understand what a *harness* is in RoboRepo, which ones are supported today, and what
each one actually receives when RoboRepo manages it.

If you are adding support for a new harness, read
[Harness Provider Interface](../../../internal/harness-provider-interface.md) instead — this guide covers the product
behavior, not the extension mechanism.

## What a Harness Is

A harness is a coding agent that reads its configuration from a directory in your home folder —
Claude Code reading `~/.claude`, Codex reading `~/.codex`, OpenCode reading `~/.config/opencode`.

Each of these tools stores broadly the same kinds of things: rules the agent should follow, skills
it can load, slash commands you can invoke, permission policy for what it may do without asking,
and MCP server registrations. Each one stores them in a *different file, format, and shape*.

RoboRepo keeps one version-controlled source of truth for that configuration and renders it into
whatever native form each harness expects. You edit rules once; Claude gets `~/.claude/CLAUDE.md`,
and Codex gets `~/.codex/AGENTS.md`. The Agents page in the portal
shows each harness's native files side by side:

![The Agents page file grid: startup token cost, rules, config, and hooks files for Claude Code and Codex](../../../images/harness-files.png)

The word "harness" is RoboRepo's term for the tool. "Provider" is the code inside RoboRepo that
knows how to talk to one — see the interface guide for that distinction.

## Currently Supported Harnesses

| Harness | id | Config home | Root config format |
| --- | --- | --- | --- |
| Claude Code | `claude` | `~/.claude` | JSON (`settings.json`) |
| Codex | `codex` | `~/.codex` | TOML (`config.toml`) |
| OpenCode 2 | `opencode` | `~/.config/opencode` | JSON (`opencode.json`) |

You do not need all of them. RoboRepo manages whichever it finds and ignores the rest. OpenCode
1.x is not supported: RoboRepo reports its version and writes nothing to its config folder.

## What Each Harness Receives

Support is not all-or-nothing. Each harness declares which capabilities it can accept, and RoboRepo
delivers exactly those. A blank cell means the harness has no native equivalent, not that support is
missing or broken.

| Capability | What it delivers | Claude | Codex | OpenCode |
| --- | --- | :---: | :---: | :---: |
| `root-config` | The harness's main settings file | ✅ | ✅ | ✅ |
| `rules` | Generated global rules the agent reads every session | ✅ | ✅ | ✅ |
| `permissions` | Allow/ask/deny policy for tools and commands | ✅ | ✅ | ✅ |
| `skills` | Shared skill folders, linked into the harness | ✅ | ✅ | ✅ |
| `slash-commands` | `/command` wrappers | ✅ | ✅ | ✅ |
| `hooks` | Scripts that run on agent lifecycle events | ✅ | ✅ | ✅ |
| `mcp` | MCP server registrations | ✅ | ✅ | ✅ |
| `package-config` | Package-owned config fragments (e.g. the usage status line) | ✅ | ✅ | ✅ |
| `telemetry-capture` | Session cost/tool-call capture | ✅ | ✅ | ✅ |
| `telemetry-rate-limits` | Rate-limit windows parsed from session data | — | ✅ | — |
| `telemetry-transcripts` | Reading past session transcripts | ✅ | ✅ | ✅ |
| `session-launch` | Reserved for starting a session from RoboRepo; adapter pending | ⚠️ | ⚠️ | — |
| `session-title` | A prompt hook that titles the session after its plan stage (plan-suite) | ✅ | — | ✅ |
| `session-title-rename` | The agent renames its own session to put a plan report's outcome mark on its title (plan-suite; Claude desktop app only) | ✅ | — | — |
| `paired-skill-gate` | A shell hook that holds a plan-store write until the plan command's always-required skills are loaded (plan-suite) | ✅ | ✅ | — |
| `background-wake` | An idle session resumes when a background command it started ends, so agents run `roborepo delivery next` in the background after a push; elsewhere they wait in the turn | ✅ | — | — |
| `turn-end-context` | A hook that gives the agent more to do once it has answered, such as a pull request that needs a follow-up (pr-followup) | ✅ | ✅ | ✅ |

Only Codex reports rate-limit windows. OpenCode keeps no Claude-style transcript of loaded skills,
so it has no paired-skill gate.
Codex and OpenCode do not document that the end of a background command wakes a session, so neither
declares `background-wake`.
Claude and Codex declare `session-launch`, but its adapter is still a stub; discovery does not add
a session-launch control.

This matters when reading `roborepo doctor` output: a harness that lacks a capability produces no
checks for it, and *no checks* looks the same as *all checks passing*. Compare a harness against the
capability table above, not against another harness's check count.

## Pull Request Follow-up

Every harness gets the same delivery rule: the agent runs `roborepo delivery next`, which opens the
pull request and waits for CI, then does what its last line says: fix a failure, resolve a conflict,
or finish the task once CI is green. Claude runs it in the background after a push and resumes when
it ends. Codex and OpenCode wait inside the turn.

The optional [PR Follow-up](../../reference/config-control-panel.md#pr-follow-up) package adds review
comments, and an automatic start: when you message a session whose branch's pull request needs
attention, the agent answers you, then follows up. The automatic start never runs by itself; it
begins only from your message. Codex runs the package's hooks only after
[you trust it](../../reference/codex-hooks.md#trusting-roborepos-hooks).

Each vendor also has features of its own for pull requests. RoboRepo does not turn them on. Their docs
were read on 2026-12-18; the features themselves were not tested.

| Feature | What it does | Runs in | Needs |
| --- | --- | --- | --- |
| [Claude desktop Auto-fix](https://code.claude.com/docs/en/desktop#monitor-pull-request-status) | Fixes failed checks and answers review comments | Your machine | `gh` |
| [Claude `/ship` and `/steward`](https://code.claude.com/docs/en/ship-command) | Watches a pull request for failed checks, conflicts, and comments, for up to 7 days | Your session | `gh` on GitHub |
| [Claude cloud auto-fix](https://code.claude.com/docs/en/claude-code-on-the-web#auto-fix-pull-requests) | Fixes failed checks and answers comments, but not conflicts | Claude's cloud | Claude GitHub App, paid plan |
| [Claude PR Steward](https://code.claude.com/docs/en/pr-steward) (beta) | Handles checks, conflicts, and comments | Claude's cloud | Team or Enterprise plan, admin setup |
| [Claude GitHub Action](https://code.claude.com/docs/en/github-actions) | Answers `@claude`, or any event you configure | GitHub Actions | GitHub app, secret |
| [Codex on GitHub](https://learn.chatgpt.com/docs/third-party/github) | Reviews a pull request, on `@codex review` or automatically | Codex cloud | Connected repo |
| [Codex event tasks](https://learn.chatgpt.com/docs/automations) | Runs a task on a review, comment, commit, or merge | ChatGPT | Connected GitHub app, eligible plan |
| [Codex in Actions](https://learn.chatgpt.com/docs/non-interactive-mode) | Example workflow that answers failed CI with a new pull request | GitHub Actions | `OPENAI_API_KEY`, workflow |
| [OpenCode on GitHub](https://opencode.ai/v1/docs/github/) (1.x docs) | Answers `/opencode` or `/oc` in a comment, and some repo events. Its docs list no trigger for failed CI | GitHub Actions | GitHub app or workflow token, model key |

A feature that runs in a cloud or in GitHub Actions is outside this machine, so RoboRepo's hooks,
permission rules, and push guard do not apply to it. There, only the repo's own branch protection
limits what it can push.

## How a Harness Gets Connected

RoboRepo discovers harnesses; you do not register them by hand.

Discovery is narrow. For each known provider, RoboRepo checks only the locations that
provider's manifest declares: its executable name on `PATH`, its home directory, its config
file, and supported macOS desktop app locations. It never scans your filesystem broadly. The
evidence it finds becomes a confidence level:

| Evidence found | Confidence |
| --- | --- |
| Validated CLI or desktop coding runtime **and** a home dir or config file | `confirmed` |
| Validated CLI or desktop coding runtime only | `probable` |
| Home directory or config file only | `possible` |
| Nothing | `absent` |

Each provider declares the minimum confidence it will accept. Meeting that bar makes the harness
eligible; RoboRepo then manages it on the next `roborepo update`.

Every supported harness requires `confirmed` — a validated runtime **plus** a home dir or config file.
A config directory left behind by another tool is only `possible` and does not enable a provider.
If a runtime exists but its home does not, launch the coding agent once. With the portal open on a
page that shows the setup banner, RoboRepo finishes setting it up within a few seconds and confirms
it. Otherwise run `roborepo update`.
RoboRepo does not create an agent's home for an app that has never launched.

On macOS, RoboRepo supports these desktop locations:

| Product | Coding runtime location |
| --- | --- |
| Claude Code in Claude Desktop | `~/Library/Application Support/Claude/claude-code/<version>/[<build>/]claude.app/Contents/MacOS/claude` |
| Codex in the desktop app | `/Applications/ChatGPT.app/Contents/Resources/codex` or `~/Applications/ChatGPT.app/Contents/Resources/codex` |

Open Claude Desktop's **Code** tab if the app exists but its Code runtime has not downloaded.
RoboRepo checks app identity and the runtime's version before counting it. An app moved outside
the listed locations is not discovered; move it back or use its CLI on `PATH`.
Codex's `tui.status_line` is a terminal footer setting. Discovery does not establish whether a
desktop app renders a footer or runs hooks in a session.

As a result:

- **Installing a new agent CLI is enough.** Install Codex, run `roborepo update`, and it
  starts receiving rules, skills, and commands. No config edit.
- **Discovery cannot invent a harness.** Only providers RoboRepo ships can be discovered. A provider
  is executable code, so configuration cannot point RoboRepo at an arbitrary module and have it run.

## OpenCode

OpenCode reaches Google's Gemini models through an API key, your ChatGPT subscription, your Claude
subscription through its Claude Agent provider (which drives your local Claude Code), and
open-weight models. RoboRepo manages what it manages for the other harnesses, and leaves models,
providers, and sign-ins to you:

| You set up in OpenCode | How |
| --- | --- |
| Gemini | The `google` provider with `GEMINI_API_KEY` |
| ChatGPT | Sign in with the `openai` provider |
| Claude | The `claude-agent` provider; run `claude auth login` first. Anthropic does not allow signing in to Claude directly in third-party tools |
| Open-weight models | Their APIs, OpenRouter, or OpenCode's Go plan |

OpenCode keeps sign-ins in its own database and accepts `{env:NAME}` in config, so no secret
enters a file RoboRepo writes.

What is different about OpenCode:

- **Safeguards run in a plugin.** OpenCode runs hooks only as plugins loaded into its own process,
  so RoboRepo installs one, `~/.config/opencode/roborepo/plugin/`, listed in `opencode.json`.
  It runs the same push guard and write-scope check as on Claude, and answers pushes, deletes, gh
  writes, and outside-repo access itself: allowed when they check out, refused otherwise. It never
  leaves one of them to an unattended approval.
- **A session can write in every worktree of its repo** that is in the repo's worktree folder, not
  only in the one made for its own work, because it stays in the folder it started in. Keep that in
  mind when several sessions work on one repo. Files that decide what an agent may do stay refused.
- **If the plugin fails to load**, OpenCode carries on without it. Pushes, deletes, and outside-repo
  access then ask you, and the hard denies still hold, but commands only the push guard catches
  (`git reset --hard`, `git clean -f`, `git merge` or `git rebase` in a checkout on `main`)
  run without a prompt. `roborepo doctor --installed` reports a plugin OpenCode did not load.
- **`opencode run --auto` relies on the plugin.** `--auto` approves every ask a policy does not
  require, so with the plugin missing it would approve those asks too.
- **Repo-level OpenCode config is ignored.** RoboRepo sets `OPENCODE_CONFIG_PROJECT_DISABLE=1` in
  OpenCode's background service, so a cloned repo cannot loosen permissions or remove the plugin.
  OpenCode then ignores repos' `opencode.json`, `.opencode/`, `.claude/`, and `.agents/`
  folders. Each repo's own `AGENTS.md` (or `CLAUDE.md` where a folder has none) still reaches the
  session: the plugin adds it.
- **Claude's global files stay out.** RoboRepo also sets `OPENCODE_DISABLE_CLAUDE_CODE=1`, so
  `~/.claude/CLAUDE.md` and `~/.claude/skills` do not load into OpenCode; OpenCode gets its own
  rules and skills.
- **Launches that skip the service skip the switch.** Every launch that goes through OpenCode's
  background service carries these settings, T3 Code's included. A `--standalone` run, or a server
  you start by hand, does not, and loads a repo's own config: do not use `--standalone` in a repo
  you do not trust.
- **Keep `opencode.json` plain JSON.** OpenCode accepts comments, but RoboRepo cannot rewrite them;
  it leaves a file with comments or trailing commas unchanged and says so. An `opencode.jsonc`
  beside it gets a warning, since OpenCode reads both.
- **Your own permission rules stay.** `permissions` and `policies` you write in `opencode.json` survive
  every install and update. Your `permissions` win over RoboRepo's, so an `allow` of yours can turn off
  one of its prompts. RoboRepo's hard denies hold whatever you allow.
- **Agents may not delete the repo folder or anything in `.git`.** The plugin refuses an `rm` that
  reaches them.
- **Deletes and GitHub comments must be plain commands.** The plugin refuses `sudo rm`, `find -exec rm`,
  `xargs rm`, or a `gh` comment behind a wrapper, because it cannot tell what they reach or which account
  they use. This check reads the command's text and cannot catch everything: a delete inside a script
  file, in Python or other code, or in downloaded text passes, for example.
- **Secret files are hidden from agents.** `.env` files, private keys, and credential folders such as
  `~/.ssh` and `~/.aws` are blocked for OpenCode's file and search tools and for every program an agent's
  shell starts. See [Secret files in OpenCode](#secret-files-in-opencode).
- **Session titles** follow the plan stage on the first plan command in a session. Once OpenCode has
  titled a session itself, RoboRepo leaves that title alone.
- **The Claude Agent route keeps the safeguards.** OpenCode gives Claude Code only OpenCode's own
  tools, so those calls pass through OpenCode's permissions and the plugin. The exception is web
  search, which uses Claude's built-in tool, outside OpenCode's permissions. In a live check, a
  `claude-agent` session asked to push to `main` had the push refused.

### Secret files in OpenCode

OpenCode has no shell sandbox of its own, so RoboRepo starts each agent shell under one that only hides
secret files. Nothing else is restricted.

| System | How files are hidden | What is hidden |
| --- | --- | --- |
| macOS | `sandbox-exec`, built in | Every file the rule names, anywhere on the disk |
| Linux with bubblewrap (`bwrap`) | Covered by empty files | The current repo, with any repo around it (except `node_modules`), and the credential folders |
| Linux without it, Windows | Not hidden: a command that names one is refused | A script that opens the file itself can still read it. `roborepo doctor --installed` warns |

What you may notice:

- A program that loads `.env` (a dev server, `docker compose`) fails in an agent's shell with "Operation
  not permitted". Run it yourself.
- On macOS only `rm` can delete a hidden file. `npm ci` fails when an installed package ships a `.pem`
  file; run `rm -rf node_modules` first.
- On macOS, programs that start a sandbox of their own (`swift build`, Codex) fail inside an agent's shell.
- Git over SSH works in every command on macOS. Git over HTTPS and `gh` can use a sign-in saved in your
  keychain only when the command is alone on its line and has no unusual options.

What is still exposed:

- Secrets that are not in those files: environment variables, or a `.env` committed to Git.
- A copy or hard link of a secret file that already has another name.
- On Linux, a plain `git push`, `pull`, `fetch`, `clone`, or `ls-remote` runs without the covers, because
  `ssh` does not work under them. Git itself sends no secret file, but a program named in Git's settings
  could read one.
- An agent that sets out to get around this: by handing a key to `ssh` as its config file, changing
  Git's settings before a plain `git fetch`, or asking a program outside its shell (Docker, OpenCode's own
  service) to read the file.

To turn this off, set "Read credential files" to allow in RoboRepo's permissions.

## Commands

```bash
roborepo harness list              # every known harness and whether it is enabled
roborepo harness detected          # discovery results, machine-readable
roborepo harness inspect <id>      # one harness's manifest, capabilities, and state
roborepo harness enable <id>       # manage this harness
roborepo harness disable <id>      # stop managing it, without uninstalling roborepo
roborepo harness refresh           # re-run discovery
roborepo harness withdraw <id>     # strip builtin-managed artifacts from that harness
```

`harness list` shows whether a CLI, desktop runtime, or both were found. `harness inspect <id>`
shows their paths, versions, and any setup warnings.

`disable` and `withdraw` differ: `disable` stops future delivery and leaves existing files alone;
`withdraw` actively removes what RoboRepo put there, except, in Codex and OpenCode, MCP servers you
added with `roborepo mcp add`. Run `withdraw --dry-run` first — it prints
exactly what it would remove and touches nothing.

An explicit `disable` survives `refresh`. Re-running discovery will not silently re-enable a harness
you turned off.

When using the portal, open **Settings → Agent Harnesses** and select **Check for harnesses** after
installing a supported harness. This runs the same discovery as `roborepo harness refresh`. For a
harness it newly enables, it also applies RoboRepo's config, as `roborepo update` would. Files you
have edited are kept. The CLI commands remain available for scripted workflows.

## Platform Support

macOS and Linux are the primary platforms and share the same install path. Windows has its own
PowerShell installer covering every supported harness — see [Windows](../first-time-setup.md#windows).

## Gemini CLI support was retired

- **What changed:** RoboRepo no longer supports Gemini CLI. Google moved individual Gemini CLI access to the Antigravity CLI (`agy`) on 2026-06-18, and RoboRepo does not support Antigravity as a harness.
- **Google models:** reached through OpenCode with a Gemini API key, and a Claude Code helper (planned).
- **What RoboRepo did before:** linked skills into `~/.gemini/skills`, wrote `~/.gemini/MANAGED_BY_ROBOREPO.md` and `~/.gemini/policies/generated-permissions.toml`, possibly wrote `~/.gemini/GEMINI.md`, and merged `hooks` and `mcpServers` entries into `~/.gemini/settings.json`.
- **After upgrading:** RoboRepo never reads or writes `~/.gemini`. Nothing is deleted automatically.
- **Recommended order, before upgrading:** run `roborepo harness withdraw gemini --dry-run` to preview, then `roborepo harness withdraw gemini --yes`. The command no longer exists after the upgrade.
- **If you already upgraded:** `roborepo doctor --installed` prints a hint listing leftover RoboRepo-owned files in `~/.gemini`: the skill symlinks into `~/.roborepo/skills`, `MANAGED_BY_ROBOREPO.md`, and `policies/generated-permissions.toml`. Remove them by hand.
- **Review by hand:** `GEMINI.md` and `settings.json` entries are never judged for you.
- **Stale state:** a leftover `gemini` entry in `~/.roborepo/harnesses/state.json` is inert.

## Where to Go Next

- [First-Time Setup](../first-time-setup.md) — install RoboRepo and put it on your `PATH`
- [Daily Use](../setup-and-daily-use.md) — day-to-day workflows
- [Harness Provider Interface](../../../internal/harness-provider-interface.md) — add support for a new harness
