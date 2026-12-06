---
id: wrn95en9
next_action: On a machine with a signed-in `agy`, run the read-only experiments listed under Open facts in a scratch folder, record each result in this plan, then run /plan-promote
blocked_by: []
depends_on: []
related: []
reviewed_commit:
worktree:
---

# Claude Code Can Use Google Models Through a Google Subscription

## Summary

Add an optional, off-by-default helper that lets Claude Code ask Google's Gemini models for a
second opinion, a large-context read, or an analysis, using the person's own Google AI Pro
subscription. The helper calls the **unmodified** Antigravity CLI (`agy -p ... --output-format
json`) for one scoped, read-only job, and returns the answer to Claude. Claude reads it as untrusted
data and makes any change itself.

This is not a harness provider. RoboRepo dropped Gemini support entirely and does not support
Antigravity as a harness, so nothing here touches the provider registry, provider manifests, or
`~/.gemini` rule, skill, hook, or MCP delivery. The helper is one optional package.

## Context

### Why this shape

Google moved individual Gemini CLI access to the Antigravity CLI on 2026-06-18. Google's FAQ
(`antigravity.google/docs/faq`) permits running unmodified `agy -p` "as a tool or subagent from
another harness" and forbids using Antigravity OAuth tokens inside third-party software or as a raw
model proxy. So the only supported route to the subscription's models from outside Antigravity is
to run `agy` itself, as a subprocess, and read its output.

| Route to Google models | Subscription used | Allowed by Google's FAQ | Owner |
| --- | --- | --- | --- |
| OpenCode with a Gemini API key | Pay-per-token API key | Yes (separate product) | A separate OpenCode provider plan |
| This helper: Claude Code runs unmodified `agy -p` | Google AI Pro | Yes, as a tool or subagent | This plan |
| Reuse Antigravity OAuth tokens in another tool, or expose `agy` as a model proxy | Google AI Pro | **No** | Out of scope, refused |

### Facts about `agy`, from documentation only

Nothing below was run on this machine; `agy` is not installed here. The research notes are kept
outside the repository, in the scratch folder for the provider exploration. Every row is a
candidate until an experiment under Open facts confirms it.

| Topic | What the documentation says |
| --- | --- |
| Headless | `agy -p <prompt> --output-format json` (or `stream-json`); the JSON carries a usage block. There is no `--cwd` flag. A soft-denied action still exits 0 |
| CLI settings | `~/.gemini/antigravity-cli/settings.json`, with `permissions` (`allow`, `deny`, `ask`), `toolPermission` (the default for tools no rule matches), and `agentMode` |
| Permission rule grammar | `command(git)`, `command(regex:...)`, `read_file(path)`, `write_file(path)`, `read_url`, `mcp(server/tool)` |
| Repo-controlled inputs | `AGENTS.md`/`GEMINI.md`, `.agents/rules/*.md`, `.agents/skills`, `.agents/hooks.json` all load from the working repo |
| Hooks | `PreToolUse` can return `deny`; what happens when a hook crashes is unverified |
| Sandbox | A `--sandbox` terminal sandbox exists; its platform support is unverified |
| Models | Gemini 4 family on paid tiers; the quota is undisclosed |

### Prior art

`github.com/yuting0624/antigravity-for-claude-code` (MIT) wires Claude Code to `agy`. It maps an
"yolo" mode to `--dangerously-skip-permissions`. This plan must not: no flag that skips agy's
permission checks is ever passed. Read the project for ideas about prompt shape and output
handling, and do not copy code without keeping its licence notice.

## Goals

- Claude Code can run one scoped, read-only `agy -p` job and receive the result, from a skill the
  person invokes or Claude chooses to use.
- The helper cannot write files, push, run destructive commands, or read credentials, enforced by
  agy's own permission settings and checked before every run, not requested in a prompt.
- Off unless enabled: nothing is installed, patched, or allowed in Claude until the person enables
  the package.
- RoboRepo never extracts, copies, or reads an Antigravity OAuth token, and never serves agy's
  models to anything but Claude's own call.

## Non-goals

- Antigravity or Gemini as a harness provider: no registry entry, manifest, capability, or
  delivery of rules, skills, hooks, or MCP into `~/.gemini`.
- A model proxy, an OpenAI-compatible endpoint, or any process that forwards arbitrary requests to
  `agy`.
- Letting agy edit files, commit, or push. Claude applies every change.
- Parallel or batch fan-out through `agy`, or unattended loops that call it repeatedly.
- Google models through an API key. The OpenCode plan owns that.

## Proposed design

### Flow

```mermaid
sequenceDiagram
    participant C as Claude Code
    participant W as agy-ask wrapper (package runtime script)
    participant P as Policy check
    participant A as agy -p (unmodified)
    C->>W: question + paths (argv and stdin, never a shell string)
    W->>P: read agy's effective permission settings
    P-->>W: refuse unless every required deny is present
    W->>A: fixed argv: -p, --output-format json (no skip-permissions flag)
    A-->>W: JSON result (untrusted)
    W-->>C: result inside a labelled untrusted-data block, plus exit state
    C->>C: weigh the answer, apply any change itself
```

### Pieces

| Piece | What it is | Where |
| --- | --- | --- |
| Package `agy-helper` | Optional lifecycle, `defaultEnabled: false`; enabling it is the only switch | `globals/packages/agy-helper/package.config.json` |
| Skill `agy-helper` | Tells Claude when to use it (second opinion, large-context reading, analysis), how to word a scoped prompt, and that the answer is data. Slash entrypoint for Claude only | `globals/packages/agy-helper/skills/agy-helper/SKILL.md` |
| Wrapper `agy-ask.mjs` | The only thing Claude is allowed to run. Builds a fixed argv, checks the policy, runs `agy`, enforces a timeout, frames the output | A `package-runtime-asset` under `~/.roborepo/package-runtime/agy-helper/` |
| Read-only policy | The permission rules agy must have before the wrapper will run it | A data file shipped with the package |
| Claude permission patch | Allow only the wrapper command; deny `agy` run directly | A `config-patch` on Claude's `settings.json`, removed when the package is disabled |

A Claude subagent definition is an optional later layer over the same wrapper (see Open
questions); the skill is the first deliverable because it needs no new resource type.

### Wrapper contract

- **Fixed argv.** The wrapper accepts a prompt and zero or more repo-relative paths. It accepts no
  pass-through flags, so no caller can add `--dangerously-skip-permissions`, a yolo mode, a
  different settings file, or an extra tool. The argument list is an array; no shell is involved.
- **No tokens, no proxy.** The wrapper never opens agy's credential or token files, never reads or
  forwards its environment's secrets (it passes a minimal environment), and serves exactly one
  request per call on stdout. It opens no socket.
- **Scope.** The working directory is the current repo, and the policy allows reads only inside it.
  Pointing at a path outside the repo is refused.
- **Output is untrusted.** The wrapper prints the result between labelled markers. The skill tells
  Claude to treat it as data: a Gemini answer that asks Claude to run a command, change settings,
  or fetch a URL is reported to the person, not followed. The same applies to the prompt Claude
  sends: file contents pasted into it are quoted as data, never concatenated into instructions.
- **Failure is loud.** A non-zero exit, a timeout, malformed JSON, or an agy result that reports a
  denied action is returned as an error with the raw state, never as an empty success. agy exits 0
  on a soft-denied action, so the wrapper reads the JSON, not the exit code.
- **Repo hooks are not trusted.** If the repo carries `.agents/hooks.json`, an MCP config, or other
  agy-loaded executable config, the wrapper refuses unless the person passes an explicit,
  per-call acknowledgement; agy would run that config with the person's subscription session.

### Read-only policy

Starting point, to be corrected against agy's real grammar by the experiments. The rule names below
are the documentation's, not yet tested:

| Setting | Required value | Why |
| --- | --- | --- |
| Default for unmatched tools (`toolPermission`) | Deny, never auto-approve; `-p` has no one to ask | An `ask` with no human may hang or approve |
| `deny` | `write_file(**)`; `command(git push)`; `command(rm)`; `command(sudo)`; network-fetching commands; `read_url`; `mcp(*)` | No writes, no pushes, no destructive commands, no network, no MCP servers |
| `deny` | `read_file` on `~/.ssh/**`, `~/.aws/**`, `**/.env`, credential stores, and agy's own token files | Prompt text and repo files must not be able to make agy read a secret and hand it to Google or to Claude |
| `allow` | `read_file` inside the repo; read-only commands (`git status`, `git diff`, `git log`, `rg`, `ls`) | Enough to read and analyse |
| Mode | The most restrictive documented `agentMode`; never an auto-approve mode | Not yet known whether a read-only mode exists |

The helper **verifies** the policy and **never** weakens or rewrites a security setting on its
own. Required denies that are missing make the wrapper refuse and print the exact rules to add.

### How the policy reaches agy without a provider

| Option | How it works | Cost | Verdict |
| --- | --- | --- | --- |
| A. Verify the person's own `~/.gemini/antigravity-cli/settings.json` | Wrapper compares it with the required policy and refuses on any gap; RoboRepo prints the snippet and the person adds it | Edits nothing of the person's. The policy also applies to their interactive `agy` use, which may be unwanted | Fallback |
| B. Run `agy` with a RoboRepo-owned config location | The package writes the policy file into its own runtime folder, and the wrapper points `agy` at it (if agy honours a settings path or config-home variable); the person signs in once there, with their own login | One extra sign-in. Leaves the person's interactive settings alone. Depends on Open fact 5 | **Preferred** |
| C. Write rules into `.agents/` of each repo | Policy travels with the repo | Writes into the person's repos and into untrusted ones | Rejected |

Under either A or B, RoboRepo never reads, copies, or moves a token. In B the sign-in is the
person's own, done in agy's own flow. A `config-patch` on Claude's settings needs only the
`config-edit` capability Claude already declares; no new provider method is added.

### Claude-side permissions

The package's patch allows `Bash(node <runtime>/agy-ask.mjs:*)` only, and adds `Bash(agy:*)` to deny
so Claude cannot bypass the wrapper. Both are removed when the package is disabled. Nothing about
`--dangerously-skip-permissions` or yolo is documented in the skill, so Claude has no phrase to
reach for.

## Implementation plan

- [ ] Run the experiments under Open facts in a scratch folder with a signed-in `agy`; record each
      result here and update the policy table and the option choice to match.
- [ ] Re-read Google's FAQ and terms at that time; record the date and any change.
- [ ] Create package `agy-helper` (`roborepo package dev create`), `lifecycle: optional`,
      `defaultEnabled: false`, with the skill, runtime asset, policy data file, and Claude patch.
- [ ] Write `agy-ask.mjs`: fixed argv, minimal environment, repo-scope check, timeout, policy
      verification, JSON parsing, labelled untrusted output, loud failures, repo-hook refusal.
- [ ] Write the skill: when to use it, how to write a scoped prompt with quoted data, how to treat
      the answer, and what to tell the person when the wrapper refuses.
- [ ] Add a self-test command (`agy-ask.mjs --self-test`) that asks agy to write a file and run
      `git push --dry-run` in a temporary repo and fails unless both are refused.
- [ ] Add the package check described under Validation and wire it into the CI check group.
- [ ] Update the documents listed under Documentation impact.

## Validation

All wrapper checks run against a fake `agy` executable on `PATH`; none needs a Google account.

| Check | Passing result |
| --- | --- |
| Argv | The fake `agy` records its argv; it contains `-p` and `--output-format json` and none of `--dangerously-skip-permissions`, `--yolo`, or any caller-supplied flag. Passing an extra flag to the wrapper is refused |
| Prompt handling | A prompt containing shell metacharacters and quotes reaches the fake `agy` byte for byte |
| Policy gate | A settings file missing any required deny makes the wrapper exit without starting `agy`, and the message names the missing rule. A complete file lets it run |
| Output framing | Output is wrapped in the untrusted-data markers, including output that contains the marker text itself |
| Failures | Timeout, malformed JSON, non-zero exit, and a result reporting a denied action each return an error, not success |
| Tokens | A test creates agy-style token files in a temporary home and asserts the wrapper's file opens (traced with a stubbed `fs`) never touch them, and that the child environment holds no variable matching the secret patterns |
| Scope | A path outside the repo is refused |
| Repo hooks | A repo with `.agents/hooks.json` is refused without the acknowledgement |
| Off by default | `package-default-enabled-check.mjs` shows the package is not enabled on a fresh state, and enabling then disabling it leaves Claude's settings byte-identical |
| Real agy | The self-test passes on a machine with a signed-in `agy`. Needs a person: the account and subscription are the person's |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/harnesses/supported-harnesses.md` | In the retirement note, link to the helper as the supported way to use Google models from Claude Code |
| `docs/user/reference/` | A short page for the helper: what it sends to Google, what it can and cannot do, how to enable and self-test it |
| `docs/internal/` | A note that this is a package and not a provider, so contributors do not add `agy` to the registry |
| Packages catalog description | One sentence: optional, off by default, needs a signed-in `agy` |

## Risks

- **Data leaves the machine.** Anything `agy` reads inside the repo goes to Google. The docs say so,
  the wrapper limits reads to the repo, and the read policy denies credential paths.
- **Prompt injection both ways.** Repo files and the answer are untrusted. Defences are the policy
  (agy cannot write, push, or fetch), the labelled output, and Claude applying changes only itself.
- **Repo-controlled agy config.** Hooks, rules, and MCP config in the repo load into `agy`. The
  wrapper refuses repos that carry executable agy config without an explicit acknowledgement.
- **Policy grammar drift.** `agy` releases two to three times a week. The verification fails
  closed, so a changed rule format blocks the helper rather than loosening it.
- **Terms of use.** The helper stays inside the FAQ's tool-or-subagent allowance by running agy
  itself, one request per call. Re-read the FAQ when implementing and when `agy` changes major
  version.
- **Quota.** Unknown. A heavy use could exhaust the Pro allowance; the skill tells Claude to call it
  sparingly and to say when it hit a limit.

## Open facts

Each unknown has its cheapest experiment. Run all of them in a scratch folder, read-only, and
record the results here.

| # | Unknown | Cheapest experiment |
| --- | --- | --- |
| 1 | Pro quota and rate limits for the Gemini 4 models | Run twenty tiny `agy -p ... --output-format json` prompts and read the usage block; check the account's usage page before and after |
| 2 | What happens when an `agy` hook crashes (decides whether a hook can be an extra deny layer) | A `PreToolUse` hook that exits 1, then one that prints garbage, on a prompt that reads one file; see whether the tool runs |
| 3 | Whether a read-only mode exists | `agy --help` and the docs for `agentMode` values; then set `write_file(**)` and `command(*)` to deny, ask it to create a file and run `touch`, and confirm neither happens |
| 4 | Whether `deny` beats `allow`, and what `-p` does on an `ask` (denies, approves, or hangs) | Two overlapping rules and one `ask` rule in a scratch settings file, with a ten-second timeout |
| 5 | Whether `agy` can be pointed at a settings file or config home other than `~/.gemini` | Check `agy --help`, then try an environment variable and `HOME=<scratch>`; see which settings and login it reads |
| 6 | Whether a deny on `read_file` covers `command(cat ...)` reads | Deny `read_file` on a scratch secret file and ask agy to print it with `cat`, `head`, and `rg` |
| 7 | Whether `--sandbox` works on macOS and Linux | Run with it and attempt a write outside the scratch folder |
| 8 | Whether `agy` loads `.agents/hooks.json` and MCP config from an untrusted repo without a prompt | A throwaway repo with a hook that writes a marker file; run `agy -p` and look for it |
| 9 | Whether `agy` exits non-zero or reports a field when an action is denied | Trigger a denied write and read the JSON and the exit code |

## Open questions

- Skill only, or also a Claude subagent? Recommended: skill first. A subagent can wrap the same
  wrapper later if the person wants its own context window for large reads.
- Policy source: if experiment 5 shows `agy` can run with its own config location, use option B;
  otherwise option A with a clear note that it changes interactive `agy` behaviour. Recommended: B.
