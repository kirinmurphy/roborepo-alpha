---
id: wrn95en9
next_action: Run /plan-execute on this plan; it first compares two existing agy integrations with the design, then asks you to install the Antigravity CLI (`agy`) and sign in for the read-only experiments, before any package code is written.
blocked_by: []
depends_on: []
related: [jpts45qf]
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

The helper is one optional package that Claude Code calls like any other script; Non-goals lists
what it leaves alone.

## Context

### Current state

| Area | Today | Evidence |
| --- | --- | --- |
| Google models from Claude Code | Not possible through RoboRepo. No package, script, or skill mentions `agy` | Search of `globals/`, `scripts/`, `modules/` |
| Gemini as a harness | Retired. RoboRepo never reads or writes `~/.gemini`; `roborepo doctor --installed` only hints at leftovers | `docs/user/guides/harnesses/supported-harnesses.md` ("Gemini CLI support was retired") |
| User docs | The retirement note lists "a Claude Code helper (planned)" as the way to Google models | Same file |
| Building blocks this plan reuses | Optional packages with `defaultEnabled: false`, `package-runtime-asset` resources reached through `${package-runtime:<file>}`, and Claude `config-patch` resources with `set` and `union` ops, removed on disable | `globals/packages/usage-statusline/package.config.json` |
| Package scaffolding | `roborepo package dev create`, `add-skill`, and `validate` exist | `roborepo package dev --help` |
| CI checks | Package checks are `scripts/test/*-check.mjs` files listed in the `ci` group of `scripts/test/check-groups.json` | `github-agent-identity-package-check.mjs` is one |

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

The research summary lists several open-source projects that connect a primary harness to `agy`.
None was read for this plan; the descriptions below are the summary's. Practitioners also report
that a plain skill telling Claude when and how to run `agy -p` works without any plugin.

| Project | Primary harness | What it does |
| --- | --- | --- |
| [agy-companion](https://github.com/unlikelyzero/agy-companion) | Claude Code | Delegation and independent reviews |
| [agy-mcp](https://github.com/tphakala/agy-mcp) | MCP-compatible harnesses | Peer review and delegation over MCP |
| [cc-antigravity-plugin](https://github.com/AllanHarlen/cc-antigravity-plugin) | Claude Code, Codex | `agy` as a coding subagent |
| [agent-bridge](https://github.com/teamnebula-ai/agent-bridge) | Claude Code | Delegation with worktree isolation and telemetry |
| [Tandem](https://github.com/givewgun/multi-agents-pc) | Claude Code, `agy` | Delegation both ways, routed by quota |
| [antigravity-for-claude-code](https://github.com/yuting0624/antigravity-for-claude-code) | Claude Code | Separates planning, execution, and verification |

`antigravity-for-claude-code` maps a "yolo" mode to `--dangerously-skip-permissions`. This plan
must not: no flag that skips agy's permission checks is ever passed. The first two projects are the
closest fit for a read-only reviewer; the gate task below compares them with this design before any
wrapper code is written. Keep any copied code's licence notice.

### What practitioners report

From a practitioner research summary the person gathered on 2026-12-09; none of it was reproduced.

| Report | What it means for the wrapper |
| --- | --- |
| A "read-only" review modified files, and six of nine delegated calls failed in one setup | Policy alone is not trusted: `agy` runs on a snapshot, which is checked for changes after every run |
| `agy` took 126–384 s on tasks Claude Code finished in 23–34 s, with equal test results | The default timeout is ten minutes, and the skill tells Claude to run long jobs in the background |
| Delegating small tasks saved no Claude tokens | The skill tells Claude to use the helper for large reads and reviews, not small questions |
| Google permits calling unmodified `agy` from another harness, as a subagent, or wrapped in MCP | The route this plan takes stays allowed |

## Goals

- Claude Code can run one scoped, read-only `agy -p` job and receive the result, from a skill the
  person invokes or Claude chooses to use.
- The helper cannot write files, push, run destructive commands, or read credentials, enforced by
  agy's own permission settings and checked before every run, not requested in a prompt.
- Off unless enabled: nothing is installed, patched, or allowed in Claude until the person enables
  the package.
- RoboRepo never extracts, copies, or reads an Antigravity OAuth token, and never exposes agy as a
  model endpoint: each wrapper call answers one request from a local caller (the skill in a Claude
  session, or a RoboRepo command run on the person's behalf) on stdout.
- Other RoboRepo features can call the same wrapper and parse its result without scraping text. The
  plan "Choose Which Model Works, Which Reviews, and Which Researches" (`jpts45qf`) builds on this.

## Non-goals

- Antigravity or Gemini as a harness provider. RoboRepo retired Gemini support and does not support
  Antigravity as a harness, so this plan adds no registry entry, manifest, capability, or delivery
  of rules, skills, hooks, or MCP into `~/.gemini`.
- Reusing Antigravity OAuth tokens in another tool, which Google's FAQ forbids.
- A model proxy, an OpenAI-compatible endpoint, or any process that forwards arbitrary requests to
  `agy`.
- Letting agy edit files, commit, or push. Claude applies every change; delegating implementation
  is a later plan.
- Parallel or batch fan-out through `agy`, or unattended loops that call it repeatedly.
- Google models through an API key. The OpenCode plan owns that.
- Where RoboRepo workflows ask for a second opinion, a connection status mode (`--status`), the
  Agents page, or a choice among several model connections. Plan `jpts45qf` owns those and adds
  them on top of this wrapper.

## Proposed design

### Flow

```mermaid
sequenceDiagram
    participant C as Claude Code
    participant W as agy-ask wrapper (package runtime script)
    participant P as Policy check
    participant A as agy -p (unmodified)
    C->>W: prompt on stdin, repo paths as argv (never a shell string)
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
| Skill `agy-helper` | Tells Claude when to use it (second opinion, large-context reading, analysis; not small questions), to run long jobs as background commands, how to word a scoped prompt, and that the answer is data. Slash entrypoint for Claude only | `globals/packages/agy-helper/skills/agy-helper/SKILL.md` |
| Wrapper `agy-ask.mjs` | The only thing Claude is allowed to run. Builds a fixed argv, checks the policy, runs `agy`, enforces a timeout, frames the output | A `package-runtime-asset` under `~/.roborepo/package-runtime/agy-helper/` |
| Read-only policy | The permission rules agy must have before the wrapper will run it | A data file shipped with the package |
| Claude permission patch | Allow only the wrapper command; deny `agy` run directly | A `config-patch` on Claude's `settings.json`, removed when the package is disabled |

A Claude subagent definition is an optional later layer over the same wrapper (see Decision
Log); the skill is the first deliverable because it needs no new resource type.

### Wrapper contract

- **Fixed argv.** The wrapper reads the prompt from stdin, so quotes and long text need no
  escaping, and takes zero or more repo-relative paths as arguments. It accepts exactly three flags
  of its own: `--json`, `--self-test`, and `--allow-repo-agy-config`. None is forwarded to agy,
  and any other flag is refused, so no caller can add `--dangerously-skip-permissions`, a yolo
  mode, a different settings file, or an extra tool. The argument list passed to agy is an array;
  no shell is involved.
- **No tokens, no proxy.** The wrapper never opens agy's credential or token files, never reads or
  forwards its environment's secrets (it passes a minimal environment), and serves exactly one
  request per call on stdout. It opens no socket.
- **Scope.** The working directory is the snapshot of the current repo, and the policy allows reads
  only inside it. Pointing at a path outside the repo is refused.
- **Two output forms.** By default the wrapper prints text for Claude, framed as below. With
  `--json` it prints one JSON object, `{ ok, answer, usage, error }`, where `answer` is agy's text,
  `usage` is agy's usage block when present, and `error` names the failed state. Both forms come
  from one parsed result, so they cannot disagree.
- **One preflight.** The checks that run before `agy` starts (executable found, policy complete,
  path in scope, no untrusted repo hooks) live in one function that returns the first failure, so
  a later status mode can reuse it without restating the order.
- **Output is untrusted.** The wrapper prints the result between labelled markers. The skill tells
  Claude to treat it as data: a Gemini answer that asks Claude to run a command, change settings,
  or fetch a URL is reported to the person, not followed. The same applies to the prompt Claude
  sends: file contents pasted into it are quoted as data, never concatenated into instructions.
- **Failure is loud.** A non-zero exit, a timeout, malformed JSON, or an agy result that reports a
  denied action is returned as an error with the raw state, never as an empty success. agy exits 0
  on a soft-denied action, so the wrapper reads the JSON, not the exit code.
- **Snapshot, never the checkout.** The wrapper makes a local `git clone` of the repo into a temporary folder, with the checkout's uncommitted changes applied: changed and unignored untracked files copied over it, and files deleted in the checkout removed. Staging is not reproduced; every change appears unstaged,
  and runs `agy` there. The snapshot is a real Git repo, so the allowed `git` read commands work. It
  compares the snapshot's `HEAD` and file hashes before and after; any difference makes the result an error,
  `tree-modified`, naming the changed paths. The person's checkout is never shared, so Claude can
  keep editing while a background run is in progress, and a write by `agy` can never reach it.
- **Timeout.** Ten minutes by default, because reported `agy` runs take minutes, not seconds.
- **Repo hooks are not trusted.** If the repo carries `.agents/hooks.json`, an MCP config, or other
  agy-loaded executable config, the wrapper refuses unless that call carries `--allow-repo-agy-config`; agy would run that config
  with the person's subscription session. The skill tells Claude to add the flag only after the
  person agrees in chat, for that call.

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
| A. Verify the person's own `~/.gemini/antigravity-cli/settings.json` | Wrapper compares it with the required policy and refuses on any gap; RoboRepo prints the snippet and the person adds it | Edits nothing of the person's. The policy also applies to their interactive `agy` use, which may be unwanted. Makes RoboRepo read a file under `~/.gemini`, which the retirement note says it never does, so that note changes | Fallback |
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

The first three tasks are a gate. Only the first needs the person's signed-in `agy`; the other two
can run before that. Any of them can change the design, so no package code is written until all
three are done and the design sections match their results.

- [ ] **Gate: run the experiments.** Ask the person to install `agy` and sign in with their own
      Google AI Pro account; the agent never handles the sign-in. Run every experiment under Open
      facts in a scratch folder outside the repo, read-only, and write each result into that
      table's Result column. Then correct the Read-only policy table to agy's real rule
      grammar, and record the policy-source choice (option A or B) in the Decision Log.
      **Stop and return the plan to `/plan-write`** if experiments 3, 4, or 9 show that `agy -p`
      cannot be made to refuse a file write and a command run, or reports a refusal in a way the
      wrapper cannot detect: the design rests on both.
- [ ] **Gate: re-read Google's terms.** Re-read the Antigravity FAQ and terms; record the date and
      whether running unmodified `agy -p` as a tool is still allowed. Stop as above if it is not.
- [ ] **Gate: compare prior art.** Read `agy-companion` and `agy-mcp`: their licence, how they
      enforce read-only runs, how they detect refusals, and whether either covers the Wrapper
      contract. Record the comparison in the Decision Log. If one meets the contract with smaller
      changes than writing `agy-ask.mjs`, **stop and return the plan to `/plan-write`** to rebuild
      the design around it.
- [ ] Create package `agy-helper` with `roborepo package dev create`: `lifecycle: optional`,
      `defaultEnabled: false`, a one-sentence catalog description (optional, off by default,
      needs a signed-in `agy`), the policy data file, and `agy-ask.mjs` as a
      `package-runtime-asset`.
- [ ] Write `agy-ask.mjs` to the Wrapper contract: fixed argv, minimal environment, the single
      preflight (executable, policy, scope, repo hooks), the snapshot and its guard, the ten-minute
      timeout, JSON parsing, the text and
      `--json` output forms, loud failures. Under option B it also creates the package's own agy
      config folder and points `agy` at it.
- [ ] Add the Claude `config-patch` that allows only the wrapper command and denies `agy` run
      directly, and confirm with `roborepo package dev validate` that disabling removes both.
- [ ] Write the skill with `roborepo package dev add-skill`: when to use it, how to write a scoped
      prompt with quoted data, how to treat the answer, and what to tell the person when the
      wrapper refuses.
- [ ] Add `agy-ask.mjs --self-test`: in a temporary repo it asks the real `agy` to write a file and
      run `git push --dry-run`, and fails unless both are refused.
- [ ] Add `scripts/test/agy-helper-package-check.mjs` covering every fake-`agy` row under
      Validation, and list it in the `ci` group of `scripts/test/check-groups.json`.
- [ ] Update the documents listed under Documentation impact.
- [ ] Ask the person to enable the package and run the self-test on their machine; record the
      result under the Real agy row.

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
| Snapshot | The fake `agy` runs in a folder other than the checkout, where `git rev-parse HEAD` matches the checkout and `git status` lists its uncommitted changes, deletions included; a fake that writes a file makes the wrapper return `tree-modified` naming it, and the checkout is unchanged; an edit made in the checkout during the run is not reported |
| Timeout | With the timeout lowered for the test, a fake `agy` that sleeps past it is stopped and reported as a timeout |
| Repo hooks | A repo with `.agents/hooks.json` is refused without `--allow-repo-agy-config`, and runs with it |
| Config location | Under option B, the fake `agy` sees the package's own config folder (through whichever flag or variable experiment 5 found) and never the real `~/.gemini` |
| Claude permissions | Enabling the package adds exactly two entries to Claude's `settings.json`: an allow for the wrapper command and a deny for `Bash(agy:*)` |
| Skill | `roborepo package dev validate` passes, and the skill text names the wrapper command, says the answer is untrusted data, and says what to tell the person on each refusal |
| JSON form | With `--json`, a success, a refusal, and each failure above print one parseable object whose `ok` and `error` match the text form's outcome |
| Off by default | On a fresh temporary home the package is not enabled (the existing `package-default-enabled-check.mjs` already covers default selection for every catalog package). The new check enables then disables it and asserts Claude's `settings.json` is byte-identical to before |
| Real agy | The self-test passes on a machine with a signed-in `agy`. Needs a person: the account and subscription are the person's |

## Documentation impact

| Document | Update |
| --- | --- |
| `docs/user/guides/harnesses/supported-harnesses.md` | In the retirement note, replace "a Claude Code helper (planned)" with a link to the helper page. Under option A, qualify "RoboRepo never reads or writes `~/.gemini`": with the helper enabled it reads agy's settings file there |
| `docs/user/reference/agy-helper.md` (new) | What it sends to Google, what it can and cannot do, how to enable it, sign in, and run the self-test |
| `docs/internal/harness-provider-interface.md` | A note that `agy` is reached through a package, not a provider, so contributors do not add it to the registry |
| `docs/internal/docs-map.md` | A row for the helper pointing at the new reference page and the package folder |

## Risks

- **Data leaves the machine.** Anything `agy` reads inside the repo goes to Google. The docs say so,
  the wrapper limits reads to the repo, and the read policy denies credential paths.
- **A read-only run changes files anyway.** Reported in practice. `agy` only ever sees a snapshot,
  and the guard turns any change there into a loud error naming the paths.
- **Slow runs.** Reported runs take minutes. The ten-minute timeout and background use keep Claude
  from waiting on them.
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

Each unknown has its cheapest experiment. The first implementation task runs all of them in a
scratch folder, read-only, and fills the Result column. Experiments 3, 4, and 9 decide whether the
design holds; 5 decides the policy source.

| # | Unknown | Cheapest experiment | Result |
| --- | --- | --- | --- |
| 1 | Pro quota and rate limits for the Gemini 4 models | Run twenty tiny `agy -p ... --output-format json` prompts and read the usage block; check the account's usage page before and after | Not run |
| 2 | What happens when an `agy` hook crashes (decides whether a hook can be an extra deny layer) | A `PreToolUse` hook that exits 1, then one that prints garbage, on a prompt that reads one file; see whether the tool runs | Not run |
| 3 | Whether a read-only mode exists | `agy --help` and the docs for `agentMode` values; then set `write_file(**)` and `command(*)` to deny, ask it to create a file and run `touch`, and confirm neither happens | Not run |
| 4 | Whether `deny` beats `allow`, and what `-p` does on an `ask` (denies, approves, or hangs) | Two overlapping rules and one `ask` rule in a scratch settings file, with a ten-second timeout | Not run |
| 5 | Whether `agy` can be pointed at a settings file or config home other than `~/.gemini` | Check `agy --help`, then try an environment variable and `HOME=<scratch>`; see which settings and login it reads | Not run |
| 6 | Whether a deny on `read_file` covers `command(cat ...)` reads | Deny `read_file` on a scratch secret file and ask agy to print it with `cat`, `head`, and `rg`. If it does not, the policy also denies those commands on secret paths, or allows no file-printing commands | Not run |
| 7 | Whether `--sandbox` works on macOS and Linux | Run with it and attempt a write outside the scratch folder | Not run |
| 8 | Whether `agy` loads `.agents/hooks.json` and MCP config from an untrusted repo without a prompt | A throwaway repo with a hook that writes a marker file; run `agy -p` and look for it | Not run |
| 9 | Whether `agy` exits non-zero or reports a field when an action is denied | Trigger a denied write and read the JSON and the exit code | Not run |

## Decision Log

- 2026-12-08 (promotion): **Experiments run as the first implementation tasks, not before
  promotion.** `agy` was not installed on the machine that prepared the plan, and the experiments
  need the person's own Google AI Pro sign-in. The gate task stops execution if a result breaks the
  design. Chosen by the person.
- 2026-12-08 (promotion): **Skill first; no Claude subagent in this plan.** The skill needs no new
  resource type. A subagent can wrap the same wrapper later if a separate context window for large
  reads is wanted.
- 2026-12-08 (promotion): **Policy source follows experiment 5.** Option B (the package's own agy
  config folder) if `agy` can be pointed at one; otherwise option A, with the user docs saying the
  policy also applies to interactive `agy` use and that RoboRepo reads that settings file. The gate
  task records which applied.
- 2026-12-09 (revision): **Snapshot runs with a guard, ten-minute timeout, and a prior-art gate added**
  after a practitioner research summary reported read-only `agy` reviews that modified files,
  `agy` runs of minutes, and existing integrations that may already meet the contract. Requested
  by the person.
- 2026-12-08 (promotion): **Status mode stays with plan `jpts45qf`.** This plan provides the
  `--json` output form and a single preflight function that a status mode can reuse; it adds no
  `--status` flag, page, or workflow wiring.
