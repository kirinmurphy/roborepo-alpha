# Supported Harnesses

Read this to understand what a *harness* is in RoboRepo, which ones are supported today, and what
each one actually receives when RoboRepo manages it.

If you are adding support for a new harness, read
[Harness Provider Interface](../../../internal/harness-provider-interface.md) instead — this guide covers the product
behavior, not the extension mechanism.

## What a Harness Is

A harness is a coding agent that reads its configuration from a directory in your home folder —
Claude Code reading `~/.claude`, Codex reading `~/.codex`.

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

You do not need both. RoboRepo manages whichever it finds and ignores the rest.

## What Each Harness Receives

Support is not all-or-nothing. Each harness declares which capabilities it can accept, and RoboRepo
delivers exactly those. A blank cell means the harness has no native equivalent, not that support is
missing or broken.

| Capability | What it delivers | Claude | Codex |
| --- | --- | :---: | :---: |
| `root-config` | The harness's main settings file | ✅ | ✅ |
| `rules` | Generated global rules the agent reads every session | ✅ | ✅ |
| `permissions` | Allow/ask/deny policy for tools and commands | ✅ | ✅ |
| `skills` | Shared skill folders, linked into the harness | ✅ | ✅ |
| `slash-commands` | `/command` wrappers | ✅ | ✅ |
| `hooks` | Scripts that run on agent lifecycle events | ✅ | ✅ |
| `mcp` | MCP server registrations | ✅ | ✅ |
| `package-config` | Package-owned config fragments (e.g. the usage status line) | ✅ | ✅ |
| `telemetry-capture` | Session cost/tool-call capture | ✅ | ✅ |
| `telemetry-rate-limits` | Rate-limit windows parsed from session data | — | ✅ |
| `telemetry-transcripts` | Reading past session transcripts | ✅ | ✅ |
| `session-launch` | Reserved for starting a session from RoboRepo; adapter pending | ⚠️ | ⚠️ |
| `session-title` | A prompt hook that titles the session after its plan stage (plan-suite) | ✅ | — |
| `paired-skill-gate` | A shell hook that holds a plan-store write until the plan command's always-required skills are loaded (plan-suite) | ✅ | ✅ |

Only Codex reports rate-limit windows.
Claude and Codex declare `session-launch`, but its adapter is still a stub; discovery does not add
a session-launch control.

This matters when reading `roborepo doctor` output: a harness that lacks a capability produces no
checks for it, and *no checks* looks the same as *all checks passing*. Compare a harness against the
capability table above, not against another harness's check count.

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

Claude Code and Codex require `confirmed` — a validated runtime **plus** a home dir or config file.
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
`withdraw` actively removes what RoboRepo put there. Run `withdraw --dry-run` first — it prints
exactly what it would remove and touches nothing.

An explicit `disable` survives `refresh`. Re-running discovery will not silently re-enable a harness
you turned off.

When using the portal, open **Settings → Agent Harnesses** and select **Check for harnesses** after
installing a supported harness. This runs the same discovery as `roborepo harness refresh`. For a
harness it newly enables, it also applies RoboRepo's config, as `roborepo update` would. Files you
have edited are kept. The CLI commands remain available for scripted workflows.

## Platform Support

macOS and Linux are the primary platforms and share the same install path. Windows has its own
PowerShell installer covering both harnesses — see [Windows](../first-time-setup.md#windows).

## Gemini CLI support was retired

- **What changed:** RoboRepo no longer supports Gemini CLI. Google moved individual Gemini CLI access to the Antigravity CLI (`agy`) on 2026-06-18, and RoboRepo does not support Antigravity as a harness.
- **Google models:** reached through OpenCode with a Gemini API key (planned) and a Claude Code helper (planned).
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
