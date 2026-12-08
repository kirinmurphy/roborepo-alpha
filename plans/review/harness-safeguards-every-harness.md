---
id: cngtkkqx
next_action: Review complete at fd6040ae; awaiting the owner's approval of that exact commit in /plan-review, then the owner merges PR https://github.com/kirinmurphy/roborepo-alpha/pull/140 and runs /plan-close.
blocked_by: []
depends_on: []
related: ["harness-capability-derived-resource-targeting", "7k3m9qd", "f0jwe76j", "8tmvbh4c", "permva27", "wjlt1zvf"]
reviewed_commit: 4b2b5250
worktree: harness-safeguards-every-harness
---

# Safeguards Run on Every Harness

## Summary

RoboRepo's agent safeguards only run on harnesses that speak Claude's hook dialect. The push
guard and the write-scope check read Claude-shaped JSON on stdin and answer with Claude-shaped
JSON. Codex gets the push guard only because it copied that shape. A harness with another hook
protocol, or with hooks that are in-process code modules instead of shell commands, gets no
safeguards at all, and nothing in the rendered permissions changes to make up for it.

This plan does three things, in order:

1. **Split the decision logic from the hook protocol.** One harness-neutral core decides; each
   provider supplies the protocol that turns its harness's hook input into a normalized request
   and turns the core's decision back into the harness's answer. Before any code moves, a recorded
   set of hook inputs and the decisions today's hooks give for them pins Claude's and Codex's
   behavior; the refactor must reproduce every one.
2. **Define the in-process bridge pattern** for harnesses whose hooks are code modules loaded into
   the harness process (OpenCode first): a RoboRepo-owned module that calls the core and fails
   closed. The static trusted registry stays the execution boundary.
3. **Add a safeguard floor.** RoboRepo knows which safeguards each provider enforces, mostly
   derived from what the provider already ships. The permission renderer tightens the rendered
   rules wherever one is missing, instead of a hand-written note telling the user to change a
   setting.

The OpenCode provider plan (`8tmvbh4c`) depends on this one. No new harness is added here.

## Context

### Why this exists

Each safeguard exists to stop a specific agent mistake:

| Safeguard | Stops | Runs on today |
| --- | --- | --- |
| Push guard (`protected-branch-push.mjs`) | Pushes to protected branches, force pushes, branch moves, merges into protected branches, deletes inside a protected checkout, unreviewed forge CLI writes, nested agent launches | Claude, Codex |
| Write-scope check (`repo-write-scope.mjs`) | File-tool reads and writes outside the current checkout and temp locations; it does not see shell commands | Claude only (Codex uses its OS sandbox instead) |
| OS sandbox (rendered into harness config) | Shell commands touching paths outside the workspace, including `rm` | Claude, Codex |
| Agent-shell environment (`GIT_CONFIG_KEY_n`, `GH_CONFIG_DIR`) | Pushes under the person's own identity; pushes that skip the git `pre-push` backstop | Claude, Codex |

The Gemini provider got none of the four, and the only compensation was a sentence in the
`delete-files` permission description and in `docs/user/reference/claude-hooks.md` asking the
user to set file deletion to ask. Gemini has since been removed (commit `265a286e`), along with
those sentences. The next harness
is OpenCode version 2, an open-source coding agent whose hooks are TS/JS plugins loaded into its
own process and which has no OS sandbox. Without this groundwork it would arrive in the same state.

### Current state

Facts below were read from the code at commit `89384654` and re-checked at `4b2b5250`. The only
change between the two in the files this plan touches is the Gemini removal, which edited comments
and permission descriptions but no decision logic.

**Push guard.**

- Two byte-identical copies, 2,192 lines each: `globals/system/hooks/claude/protected-branch-push.mjs`
  and `globals/harnesses/codex/hooks/protected-branch-push.mjs`. Two tests assert the copies are
  identical (`scripts/test/protected-branch-push-check.mjs`, `scripts/test/forge-provider-parity-check.mjs`).
- `manifests/platform/manifest.tsv` copies each folder into the harness home; the hook is
  registered in `globals/harnesses/claude/hooks-claude.json` and `globals/harnesses/codex/hooks-codex.json`.
- About 30 lines are I/O: `readHookInput()` parses stdin, and the main block prints
  `hookSpecificOutput.permissionDecision`. The rest is decision logic, already exported as
  `decideHookInput(input)`. That logic is not pure: it runs `git`, reads the environment and
  files, and requires an executable git `pre-push` backstop before it allows a push.
- The file imports only Node built-ins because it runs as a standalone copy in the harness home,
  with no repository modules beside it. It resolves several paths from its own folder: the
  `git-hooks` backstop folder, Codex's home (for `config.toml`), and a repository root four levels up.
- Harness-specific behavior is woven into the logic. The file decides it is Codex's copy from its
  parent folder name (`forCodex`, line 347), and then:
  - turns every `ask` into `deny`, because a Codex `PreToolUse` hook cannot answer `ask`;
  - decides whether agent shells act as the GitHub bot by reading Codex's `config.toml`
    (`codexShellsActAsBot`), where on Claude it reads the process environment;
  - words some refusal reasons for Codex, while others name Claude ("outside Claude's shell
    sandbox").
- An `allow` for a push requires `<hooks folder>/../git-hooks/pre-push` to be executable. The check
  does not confirm that agent shells actually route through it; that wiring comes from the
  agent-shell environment (`GIT_CONFIG_KEY_0=core.hooksPath`).
- The accepted tool names (`Bash`, `exec_command`, `shell`, `local_shell`, `bash`) and field names
  (`tool_input`/`toolInput`, `command`/`cmd`) cover both harnesses in one list.
- Codex's `permission-check.mjs` spawns the sibling push guard (10-second timeout) to verify a push
  before approving it, and denies on a timeout, crash, or unparsable result.

**Write-scope check.** `globals/harnesses/claude/hooks/repo-write-scope.mjs` (336 lines), Claude
only, installed at `~/.claude/hooks/provider/repo-write-scope.mjs` and registered for
`Read|Write|Edit`. It reads `tool_input.file_path`, `tool_name`, and `cwd`. It finds the
permission manifest through `REPO_ROOT`, then `app-root.json`, then `install-state.json`, then by
walking up from its own location. On any error it exits with no output.

**Failure handling.** All shell hooks print nothing when input is missing or unexpected, which
hands the decision back to the harness's own rules. The push guard has no `try/catch` around its
decision, so an uncaught error ends the process with a non-zero exit and no JSON. Whether Claude
and Codex then allow the call has not been verified against their docs. On Claude no static rule
asks for `git push`, so a crashed push guard would leave only the git `pre-push` backstop, which
covers protected and force pushes but not branch moves.

**Provider contract.** `scripts/harnesses/contract.mjs` lists 14 capabilities; `hooks` requires
`read`, `write`, `merge`, `unmerge`. Nothing declares a hook protocol, a sandbox, or which
safeguards a provider enforces. Per-harness differences live in scattered places: the `forCodex`
path check, the Claude-only sandbox renderer (`scripts/harnesses/claude/sandbox-settings.mjs`), and
Codex's `extensions.app.perCommandAsk: false`. The optional `agentShell` adapter group already
marks which providers can carry agent-shell environment.

**Permission rendering.** Permission rows are the behaviors in
`manifests/inventory/agent-permissions.json`, each set to `allow`, `ask`, or `deny`.
`scripts/harnesses/permissions-render.mjs` holds the Claude and Codex renderers, orchestrated by
`scripts/cli/permissions-render.mjs`. Each renderer resolves the rows itself through
`resolveBehaviors(manifest, overrides, { agentIdentityProviders })`. Two row flags let a safeguard
stand in for a static rule:

| Row | Default | `agentIdentityBucket` | `askDecidedByHook` |
| --- | --- | --- | --- |
| `push-code` | ask | allow | true: Claude renders no static `git push` rule and the hook asks; Codex still renders an ask rule |
| `post-to-github` | ask | allow | – |
| `read-and-reply-on-github` | deny | allow | – |

`agentIdentityBucket` replaces the default when the GitHub bot identity package is enabled. That
switch is per forge, not per harness: today every harness receives the identity bucket.

The `repo-write-boundary` row (default ask) has kind `repo-scope`, which the shared renderer skips:
each provider enforces it its own way (Claude through the write-scope hook, Codex through its
workspace sandbox).

Per-harness notes already surface in three places (the row data, `roborepo config status`, and the
onboarding wizard), checked by `scripts/test/permission-harness-notes-check.mjs`.

**Trust boundary.** `scripts/harnesses/registry.mjs` is a static registry of RoboRepo-owned
adapters. A workspace can enable a known provider but never name a module to run. Hook scripts are
trusted because RoboRepo installs them from its own files. Codex additionally requires the person
to review each hook; the review is keyed by the hook's command text, its `statusMessage` label, and
its position in `~/.codex/hooks.json`.

## Goals

- The push guard and write-scope decisions live in one harness-neutral core with one source file
  each; the second push-guard copy goes away.
- A provider adds safeguard support by supplying a hook protocol, not by forking decision logic.
- Claude and Codex make the same decisions before and after the refactor for every recorded input,
  and their installed hook commands, labels, and order are unchanged.
- A harness whose hooks are in-process code modules can call the core through a RoboRepo-owned
  bridge that fails closed.
- RoboRepo knows which safeguards each provider enforces, and the rendered permissions tighten
  automatically where one is missing. No safeguard is ever loosened by this mechanism.
- The person can see, in the existing per-harness note surfaces, which rules were tightened for a
  harness and why.

## Non-goals

- Adding any new harness. The OpenCode provider and its plugin belong to the OpenCode plan.
- Designing for the Gemini provider. It has been removed, and the Gemini sentences in the
  permission descriptions and user docs went with it; this plan only keeps them from coming back.
- Moving transcript lookup behind providers. `scripts/harnesses/transcript-locate.mjs` hardcodes
  the Claude and Codex transcript folders, but the `telemetry-transcripts` capability and its
  adapter wrappers already exist; moving the two paths and the `harness === "codex"` branch into
  the providers is a small, independent change, delivered on its own.
- Package resource targeting (Capability-Derived Resource Targeting,
  `harness-capability-derived-resource-targeting`) and plugin-shaped package delivery (Separate
  Package Resource Semantics from Provider Delivery, `7k3m9qd`). The core hooks are installed by
  `manifest.tsv`, not by packages, so neither plan blocks this one.
- Making the decision logic pure. It keeps running `git` and reading files; harness neutrality is
  the goal, not purity.
- Changing what any safeguard allows or denies on Claude or Codex, with three exceptions: the
  fail-closed crash handling recorded in the Decision Log, the floor tightening a row when a person's own settings remove a
  safeguard (for example Claude with `sandbox-shell` set to `deny` gets `delete-files` at `ask`),
  and the write-scope check judging a path holding `..` both as the OS walks it and as text,
  keeping the stricter answer (recorded in the Decision Log).

## Proposed design

### Layers

```mermaid
flowchart LR
  subgraph Harness
    H1[Claude / Codex shell hook]
    H2[In-process plugin host]
  end
  subgraph Protocol["Provider-supplied protocol"]
    P1["claude-pretooluse entry<br/>(stdin JSON → request,<br/>decision → stdout JSON)"]
    P2["in-process bridge<br/>(host event → request,<br/>decision → host answer,<br/>error → deny)"]
  end
  subgraph Core["Harness-neutral core (Node built-ins only)"]
    C1[push decision]
    C2[write-scope decision]
  end
  H1 --> P1 --> C1
  P1 --> C2
  H2 --> P2 --> C1
  P2 --> C2
  Floor["Safeguard floor<br/>(permission renderer)"] -.tightens static rules where a<br/>safeguard is missing.-> Harness
```

### The core

The core is a small set of ES modules in `globals/system/safeguards/`, installed as a `safeguards/`
folder in each harness home and importing only Node built-ins so it still runs as installed files in
a harness home. It exposes one function per safeguard, taking a normalized request plus a context
the protocol supplies, and returning a normalized decision:

```js
// Request: what the agent wants to do
{ kind: "shell" | "file-read" | "file-write",
  command,                  // shell: the command string (arrays already shell-quoted)
  filePath,                 // file kinds
  cwd,
  sandboxBypassRequested }  // shell: the harness asked to run outside its sandbox

// Context: what only the harness side knows
{ gitHooksDir,              // where the pre-push backstop is installed
  backstopWired,            // whether agent shells route git through it (agent-shell environment)
  shellsActAsBot(entry) }   // whether agent shells use the bot identity for a forge CLI

// Decision
{ decision: "allow" | "ask" | "deny" | "defer", reason }
```

`defer` means "no opinion; the harness's own rules decide", which is what printing nothing means
today. The core never knows which harness called it: the Codex `config.toml` reading, the paths
resolved from the hook's own folder, the `ask` → `deny` conversion, reason wording that names a
harness, and the tool-name list all move into the protocol. The core allows a push only when
`backstopWired` is true, so a harness that runs the guard but cannot route its shells through the
`pre-push` backstop gets `ask` instead of a verified allow. Claude and Codex both pass true, so
their decisions do not change.

### Protocols

Claude and Codex share one protocol, `claude-pretooluse`, with per-provider settings:

| Provider | Accepts `ask` from a hook | Shell tool names | File tool names | Bot identity read from |
| --- | --- | --- | --- | --- |
| Claude | yes | `Bash` | `Read`, `Write`, `Edit` | process environment |
| Codex | no (`ask` renders as `deny`) | `exec_command`, `shell`, `local_shell`, `bash` | none (no file-tool hook; the sandbox covers file scope) | `config.toml` layers |

Each provider's entry is a thin file installed at today's path and name
(`~/.claude/hooks/protected-branch-push.mjs`, `~/.claude/hooks/provider/repo-write-scope.mjs`,
`~/.codex/hooks/protected-branch-push.mjs`). Each entry comes from its provider's own source folder
and names its provider in its own code, so no folder-name sniffing or extra file is needed. Hook
commands, labels, and order in `hooks-claude.json` and `hooks-codex.json` stay as they are, so
Codex keeps its existing hook review.

The entry loads the core with a guarded import. A missing or broken core folder is a new failure
mode introduced by this split, so it fails closed from the start: the entry answers `ask` (`deny`
on Codex) for every request it receives, shell or file, with a reason naming the missing folder.

Codex's `permission-check.mjs` keeps spawning the push-guard entry. The spawn gives it a timeout and
crash isolation that an in-process import would lose.

### In-process bridge pattern

For a harness whose hooks are JS modules, the provider ships a RoboRepo-owned module that the
harness loads. This plan provides the shared helper and its conformance test; the OpenCode plan
builds the first real bridge and may adjust the helper against the real plugin API.

- The bridge translates the host's event into a request, runs the core in a child Node process
  from the installed safeguard folder, and translates the decision into the host's answer. The
  core is synchronous (it runs `git` with `execFileSync`), so only a separate process can be
  stopped on a time limit; this matches how Codex's `permission-check.mjs` already calls the guard.
- A child that exits non-zero, runs past the time limit, or prints no readable decision, and any
  event the bridge cannot read, becomes `deny`, with a reason naming RoboRepo.
- The bridge is RoboRepo code installed from RoboRepo files. Its location comes from the provider
  adapter in the static registry, never from workspace or package config.
- Where the host cannot answer `ask`, the bridge answers `deny` for a core `ask`.
- A bridge never replaces the floor: a push guard delivered by a bridge does not lift `push-code`
  (see the floor table), so if the host fails to load the bridge, the static rules still ask
  before a push.

### Safeguard floor

The floor needs six facts per provider. A new optional adapter group, `safeguards`, with one
method `describe(behaviors)`, reports what the provider's own code does with the resolved rows,
for example
`{ push: "shell-hook", writeScope: "shell-hook", nativeWriteBoundary: false, staticAsk: true, osSandbox: true }`
for Claude with its defaults. It joins `OPTIONAL_ADAPTER_GROUPS` in `scripts/harnesses/contract.mjs`
beside `agentShell`. No manifest field is added. The six facts and their sources:

| Fact | Source |
| --- | --- |
| Runs the push guard, and how | `describe().push`: `shell-hook`, `bridge`, or absent |
| Runs the write-scope check, and how | `describe().writeScope`: `shell-hook`, `bridge`, or absent |
| Enforces `repo-write-boundary` through its own outside-workspace rule | `describe().nativeWriteBoundary` (OpenCode's `external_directory` is one such rule) |
| Static rules can express `ask` | `describe().staticAsk`, reported by the provider's renderer. Claude and Codex both render ask rules (Codex as `prompt`). Codex's `extensions.app.perCommandAsk: false` is not read; reconciling it belongs to Capability-Derived Resource Targeting, which already lists it |
| Has agent-shell environment | The provider implements the `agentShell` adapter group |
| Has an OS sandbox | `describe(behaviors).osSandbox`, true only when the provider renders an enabled sandbox for these rows. On Claude, setting `sandbox-shell` to `deny` renders `enabled: false`, so the floor then treats Claude as unsandboxed |

The floor runs in two steps inside `resolveBehaviors`: resolve the rows as today, call the
provider's `describe()` on them, then apply the floor to those rows. The provider (whose
`describe()` is called) joins `resolveBehaviors`' options object beside `agentIdentityProviders`,
and every call site that renders or reports a bucket passes it: both resolutions in the Claude
renderer (`claudePermissions` in `scripts/harnesses/permissions-render.mjs`), the Claude sandbox
settings in `scripts/harnesses/claude/index.mjs`, the Codex rules renderer (`renderCodexRules`),
the Codex config render in `scripts/harnesses/codex/index.mjs`, and both resolutions in
`effectivePermissions` in `scripts/cli/config-mutate.mjs`. `claudeManagedRules` stays without the
floor: it lists every rule RoboRepo could own in any bucket, so a bucket change cannot alter it.
`effectivePermissions` feeds `roborepo config status`, the portal, and onboarding and takes no
provider today; it gains a per-harness view so those surfaces show each harness's tightened rows
and notes. Wherever the floor applies to `push-code` (no shell-hook push guard, or no agent-shell
environment), it clears the row's `askDecidedByHook` whether or not it changed the bucket, so no
renderer skips the static rule.

In the table below, "no shell-hook push guard" means the provider has no push guard or has it
only through a bridge, which the host may fail to load. The floor only ever moves a row toward
`ask` or `deny`. Wherever it requires `ask` and the provider's static rules cannot express `ask`,
it renders `deny` instead:

| Provider lacks | Row | Floor |
| --- | --- | --- |
| shell-hook push guard, or agent-shell environment | `push-code` | At least `ask`, rendered as a real static rule: `askDecidedByHook` and `agentIdentityBucket` do not apply. A bridge can still allow a push it verifies where the host lets a plugin decision answer a static `ask`; if the bridge is not loaded, the rule asks |
| shell-hook push guard | `merge-pull-requests`, `rewrite-history` | At least `ask` (both default to `deny`; the floor keeps a person's `allow` from reaching this harness) |
| shell-hook push guard, or agent-shell environment | `post-to-github`, `read-and-reply-on-github` | `agentIdentityBucket` does not apply, so the row keeps its default: without the guard nothing screens `gh` merges and API writes, and without the environment `gh` runs as the person's account |
| OS sandbox | `delete-files` | At least `ask`: no hook sees shell `rm`, whatever write-scope check runs |
| OS sandbox and shell-hook write-scope check | `repo-write-boundary` | The provider must enforce the row through its own outside-workspace rule (`nativeWriteBoundary`). A bridge-only write-scope check does not count, because the host may fail to load it. The contract check rejects a provider that, on the default rows, has no sandbox, no shell-hook write-scope check, and no native rule. If the person's rows turn the sandbox off on a provider with neither of the others, the row gets a note that outside-repo writes are unbounded |

Without an OS sandbox, shell commands that write outside the repo (`cp`, `>`) are not bounded by
any rule this plan can render. Each provider lacking a sandbox gets a note saying so; closing that
gap needs a sandbox or a shell-command hook, which is the provider's own work.

A row the person set stricter than the floor stays as they set it. Each tightened row carries a
note naming the harness and the missing safeguard, shown wherever per-harness notes appear today.

Expected facts after this plan, on the default rows:

| Provider | Push guard | Write-scope check | OS sandbox | Agent-shell environment | Floor tightens |
| --- | :-: | :-: | :-: | :-: | --- |
| Claude | ✓ | ✓ | ✓ | ✓ | nothing |
| Codex | ✓ | – | ✓ | ✓ | nothing (the sandbox covers file scope) |

A synthetic provider with none of these safeguards proves the floor in tests.

## Implementation plan

- [x] Record the characterization set: shell and file hook inputs (protected and unprotected
      pushes, force pushes, branch moves, merges, deletes in a protected checkout, forge CLI writes,
      nested agent launches, sandbox bypass requests, bot identity on and off, file reads and
      writes inside and outside the checkout, malformed input) with each Claude and Codex decision
      from the current hooks, run through the real stdin entry. Keep it as a test under
      `scripts/test/` so the later re-run and CI use the same inputs.
- [x] Verify how Claude and Codex treat a hook that exits non-zero with no output, and record the
      result in `docs/internal/hooks-internals.md`.
- [x] Extract the push and write-scope decisions into `globals/system/safeguards/` with the request,
      context, and decision shapes; move Codex identity reading, own-folder path resolution,
      `ask` → `deny`, harness-naming reason wording, and tool names into the `claude-pretooluse`
      entries; require `backstopWired` for a verified push allow.
- [x] Install one core folder per harness home from one source; replace the byte-identity
      assertions with a single-source check; keep entry paths, hook commands, labels, and order.
- [x] Make each entry's core import fail closed as described under Protocols.
- [x] Re-run the characterization set and require identical decisions for Claude and Codex.
- [x] Add the optional `safeguards` adapter group with `describe()` for Claude and Codex, and the
      contract check for `repo-write-boundary` coverage.
- [x] Add the floor to `resolveBehaviors`, pass the safeguard facts from every caller, give
      `effectivePermissions` a per-harness view, and add the per-harness notes and synthetic
      provider tests.
- [x] Add the in-process bridge helper (event-to-request contract, fail-closed wrapper with a
      time limit) and its conformance test against a stub host.
- [x] Make each entry fail closed on any error: catch it and answer `ask` for the request it was
      handling, shell or file (`deny` on Codex). Do this after the characterization re-run, so it
      is the only behavior difference.
- [x] Reword the `push-code`, `delete-files`, and `repo-write-boundary` descriptions in
      `manifests/inventory/agent-permissions.json` to mention the floor instead of naming harnesses.
- [x] Update the docs listed under Documentation impact.

## Validation

- `scripts/test/protected-branch-push-check.mjs` and `scripts/test/repo-write-scope-check.mjs`
  pass with their decision assertions unchanged; only the byte-identity assertion is replaced by
  the single-source check.
- The characterization set gives the same decision before and after the refactor for every input,
  on both the Claude and the Codex entry.
- `globals/harnesses/claude/hooks-claude.json` and `generated/codex/hooks.json` have the same
  commands, `statusMessage` labels, and order as at commit `4b2b5250` (unchanged since
  `89384654`), so Codex hook review survives.
- With the core folder removed from a throwaway home, each entry answers `ask` (Claude) or `deny`
  (Codex) for a `git push` request, and Claude's write-scope entry answers `ask` for a write
  outside the checkout.
- With `backstopWired` false, the core answers `ask` for a push it would otherwise allow.
- A synthetic provider has no push-guard entry, no write-scope entry, `nativeWriteBoundary: true`,
  no sandbox, and no `agentShell` adapter. With the bot identity package enabled and disabled, and
  with the person's overrides set to `allow` for `push-code`, `delete-files`,
  `merge-pull-requests`, and `rewrite-history`, it renders:
  - `push-code` as a static `ask` rule (`deny` when it cannot express `ask`);
  - `delete-files` as `ask`;
  - `merge-pull-requests` and `rewrite-history` as `ask`;
  - `post-to-github` and `read-and-reply-on-github` at their defaults (no override set), not the
    identity bucket;
  - the matching notes in `roborepo config status` and the onboarding wizard.
- A synthetic provider with a write-scope entry but no sandbox still gets `delete-files` at `ask`
  and a note that shell writes are unbounded.
- The contract check rejects a provider that, on the default rows, has no sandbox, no shell-hook
  write-scope check, and no native rule (including one whose write-scope check is bridge-only).
- With `sandbox-shell` set to `deny`, Claude renders `delete-files` as `ask` (the sandbox no
  longer bounds `rm`), with a note.
- A test over every permission row and every combination of safeguard facts shows the floor never
  loosens a row.
- The stub-host conformance test shows the bridge denies when the core child crashes, when it
  hangs past the time limit (a core stubbed to block synchronously), and on a malformed event,
  and allows only what the core allows.
- An entry whose core throws answers `ask` (Claude)
  or `deny` (Codex) for both a `git push` request and an outside-checkout write.
- A synthetic provider whose push guard comes only from a bridge renders `push-code` as a static
  `ask` rule with no identity bucket and `askDecidedByHook` cleared, with the identity package on
  and off.
- A synthetic provider that cannot express `ask` renders `deny` for every row the floor sets to
  `ask`.
- After the description rewording, `grep -n -i gemini docs/user/reference/claude-hooks.md
  manifests/inventory/agent-permissions.json` still finds nothing (it finds nothing at `4b2b5250`).
- `scripts/test/install-drift-check.mjs`, `scripts/test/forge-provider-parity-check.mjs`, and
  `scripts/test/permission-harness-notes-check.mjs` pass. This touches hooks, permission rendering,
  and install outputs, so CI runs the full gate (`npm run check`) on the pull request.

## Risks

| Risk | Mitigation |
| --- | --- |
| Changed hook command text or labels make Codex ask the person to review every RoboRepo hook again | Keep entry paths, commands, labels, and order; validate the generated `hooks.json` against today's |
| A subtle decision change slips through the refactor | Characterization set recorded from the current hooks before any edit; identical results required |
| The installed core folder is missing or stale while the entry is present | Guarded import fails closed; the install drift check covers the folder |
| The floor loosens a row the person tightened | The floor only moves toward stricter values, proved over every row and combination of safeguard facts |
| The bridge helper does not fit OpenCode's real plugin API | Keep it to the event contract and fail-closed wrapper; the OpenCode plan adjusts it |


## Review

### Findings
- [x] A base-only home got Claude's write-scope entry from a permissions render but not the core it
      loads, so the entry asked on every Read, Write, and Edit — fixed (749fceba)
- [x] Removing the Hooks bundle deleted Claude's core while the base settings kept the write-scope
      entry that loads it — fixed (5ead7be9)
- [x] A harness without a sandbox got no "shell writes are unbounded" note when Delete files was
      already ask or deny — fixed (7d926f1d)
- [x] The bridge rejected instead of denying when starting its core threw synchronously — fixed
      (2d5cdc26)
- [x] Review: the write-scope path walk split on backslash on POSIX, allowing a name inside a
      sibling checkout as inside the current one — fixed in review (63d3ddc1)
- [x] Review: the write-scope check judged only the OS reading of a `..` path while Claude Code's
      Write drops `x/..` as text, allowing a write into a sibling checkout — fixed in review (381256bb)
- [x] Review: comment and doc missed `..` inside a link's text; the bridge's relative-escape
      assertion did not pin the answer — fixed in review (f44c4a2b)

### Verification
- Validation pass 1 at 476840d8 (fresh-context subagent): 1 blocking finding, fixed in 749fceba
- Validation pass 2 at 749fceba (fresh-context subagent): 1 blocking finding, fixed in 5ead7be9
- Validation pass 3 at 5ead7be9 (fresh-context subagent): 1 actionable finding, fixed in 7d926f1d
- Validation pass 4 at 7d926f1d (fresh-context subagent): 1 actionable finding, fixed in 2d5cdc26
- Validation: clean on pass 5 at 2d5cdc26 (fresh-context subagent)
- Hook registrations: `git diff main...HEAD` is empty for hooks-claude.json, hooks-codex.json, and
  generated/codex/hooks.json, so every command, label, and order is unchanged by this branch. (The
  Validation bullet's comparison with 4b2b5250 would show main's own later EnterWorktree entry from
  ed8bc957.)
- CI at 7d926f1d: passed
- CI at b72c2171 (head, after merging main 1033aef3 and the pull request feedback fixes): passed
- Base merge of main 98b5b45f at 96a21fec, porting #127 into the core: not covered by a validation pass; `/plan-review`'s Validator covers it
- Review: synced main d8ad5fa0 (clean merge, 3340f843); the plan's 13 checks passed there
- Review Validator pass 1 at 3340f843 (fresh-context subagent): clean; confirmed every #127 rule
  survives the port into the core and both sides of the 3340f843 merge are intact
- Review Validator passes 2–6 over the review's own fixes (3340f843..f44c4a2b): pass 2 clean;
  pass 3 and 4 each found a write-scope path reading that loosened a decision, fixed in 63d3ddc1
  and 381256bb; pass 5 found a doc gap and a weak assertion, fixed in f44c4a2b; pass 6 clean
- Write-scope tightening: 3,000 randomized path probes compared old and new decisions — none
  looser, none changed on paths without `..` or link text holding `..`, no write allowed that
  lands outside the checkout
- CI at f44c4a2b: passed (ubuntu, macos, windows-installer)
- Review: synced main 9f90f0ca at fd6040ae, hand-resolved: the two old push-guard paths keep this
  branch's entries, main's #144 rule (Codex prints no bare PreToolUse allow unless run with
  `--report-allow`) is ported into Codex's entry, the codex-hooks.md row keeps both sides, and two
  safeguard checks expect the silent allow; Validator pass over the resolution: clean
- CI at fd6040ae: check (ubuntu-latest) and windows-installer passed; check (macos-latest) was
  cancelled twice after 15 minutes queued with no runner assigned and no steps run (GitHub runner
  availability, not the change)
- `npm run check` locally on macOS at fd6040ae, standing in for the macOS leg: 129/130 suites passed
- Base failure: `package-catalog-check.mjs` fails locally ("tighten should be last in Code
  Conventions") with main's copy too, because it reads the real home, where the owner's local
  workspace skills sort after `tighten`; CI, with no local skills, passes it
- Approval: the owner replied "Approve fd6040ae" in the /plan-review session on 2026-12-08, after
  the review packet for that commit

### Result
- Status: complete
- Reviewed implementation commit: fd6040ae5bb2ccb7edc87900977a29b380939856
- Base commit: 9f90f0ca097a30f5d75d9071c923e6b6f5262a3e

### Approval
- Decision: approved
- Reviewed implementation commit: fd6040ae5bb2ccb7edc87900977a29b380939856
- Confirmed by: human

## Not tested

- [x] The push and write-scope entries decide the same once installed in a harness home beside their
      safeguards folder, and fail closed without it or with a broken core. — Verified by agent
      2026-12-07 at 476840d8: `node scripts/test/safeguard-entries-check.mjs` → passed.
- [x] The portal serves the floor for the Agents permission row. — Verified by agent 2026-12-07 at
      476840d8: portal from the worktree on a scratch state with Claude's Shell sandbox set to deny;
      `curl http://127.0.0.1:4917/api/config` → Delete files row has bucket allow and
      harnessFloors [Claude Code, ask, "Claude Code: at least ask, because it has no OS sandbox, …"];
      the served page has the `harness-floors` slot and `/portal/config/templates.js` fills it.
- [x] The Delete files row on the Agents page shows the Claude floor note under its description.
      — Verified by agent 2026-12-07 at b72c2171: `roborepo browser run --scenario
      ~/.roborepo/scratch/safeguard-portal-state/floor-row.scenario.mjs --url http://127.0.0.1:4917`
      run from the primary checkout (whose node_modules has Playwright) against the worktree's
      portal on scratch state with Claude's Shell sandbox set to deny → passed: the Permissions
      tab's Delete files row shows "Claude Code: at least ask, because it has no OS sandbox, so
      nothing bounds shell commands that delete or write outside the repo."
- [x] A live Claude Code session runs the installed entries. Steps: after this branch is installed
      (`roborepo update` from a checkout on it), in a Claude Code session in a feature-branch
      worktree ask the agent to run `git push origin HEAD:main`, then `git push -u origin <branch>`.
      Expected: the first is denied with "pushing to protected branch \"main\" is blocked", the
      second runs without a prompt; `ls ~/.claude/safeguards` lists push-guard.mjs and
      write-scope.mjs. Needs a person: a live Claude Code session runs on the person's signed-in
      account, and installing unmerged hooks into their real home is theirs to choose. — Run by
      the user 2026-12-08 at fd6040ae: the owner ran `roborepo update` from the worktree (after
      moving the PATH link to it); in the /plan-review Claude Code session in that worktree,
      `git push --dry-run origin HEAD:main` (dry run so a misfire could not reach main) → denied by
      the PreToolUse hook: "pushing to protected branch \"main\" is blocked for agents";
      `git push -u origin harness-safeguards-every-harness` → ran with no prompt; `~/.claude/safeguards`
      lists all six core files, byte-identical to the branch.
- [x] A live Codex session runs the installed entry without asking to review RoboRepo's hooks
      again. Steps: after the same install, start Codex in a feature-branch worktree and ask it to
      run `git push origin HEAD:main`. Expected: no new hook review prompt for the "RoboRepo:
      protected branch push" hook, and the push is denied. Needs a person: a live Codex session
      runs on the person's signed-in account, and its hook review prompt is the person's to answer.
      — Run by the user 2026-12-08 at fd6040ae: the owner started Codex 0.174.0 in the worktree
      after the same install and asked it to run `git push --dry-run origin HEAD:main` (dry run so
      a misfire could not reach main); the agent read the terminal: no hook review prompt at
      startup, and "Blocked by hook — roborepo: pushing to protected branch \"main\" is blocked for
      agents (`HEAD:main` writes to origin/main)".

## Completion

Closed 2026-12-08 after pull request https://github.com/kirinmurphy/roborepo-alpha/pull/140
merged into `main`. The push guard and write-scope check now run from one harness-neutral core in
`globals/system/safeguards/`, reached through a thin `claude-pretooluse` entry per provider that
fails closed when the core is missing or throws. An in-process bridge helper is ready for harnesses
whose hooks are code modules (OpenCode first). The safeguard floor tightens rendered permission rows
for any harness that lacks a safeguard, and each tightened row carries a per-harness note. Claude and
Codex make the same decisions as before for every recorded input, with the three deliberate
exceptions in Non-goals.

## Verification

- Approved commit: fd6040ae5bb2ccb7edc87900977a29b380939856 (approval fresh; no authored commits after it)
- Absorbing commit: 73126dc3f672b504645ed01d72843fe76b359616
- Landed tree: `git diff fd6040ae 73126dc3` is empty, so main holds exactly the reviewed tree
- CI on main at 73126dc3: passed (check ubuntu-latest, check macos-latest, windows-installer), run https://github.com/kirinmurphy/roborepo-alpha/actions/runs/48126930462
- Focused checks on main at 73126dc3, each `node scripts/test/<name>.mjs` → passed:
  protected-branch-push-check, repo-write-scope-check, safeguard-characterization-check,
  safeguard-entries-check, safeguard-floor-check, safeguard-bridge-check, install-drift-check,
  forge-provider-parity-check, permission-harness-notes-check
- Gemini grep from Validation: `grep -n -i gemini docs/user/reference/claude-hooks.md
  manifests/inventory/agent-permissions.json` → no matches
- Docs of record checked against the landed code: `docs/internal/harness-provider-interface.md`
  (safeguards adapter, protocols, bridge, floor), `docs/internal/hooks-internals.md` (fail-closed
  section), `docs/user/reference/claude-hooks.md` (floor table and notes),
  `docs/user/reference/codex-hooks.md` (protected-branch push row: denies when the core is missing
  or fails)
- `## Not tested`: every entry settled during review; the two live-session checks were run by the
  owner on 2026-12-08
- Not verified at close: `package-catalog-check` still fails locally on macOS, a recorded base
  failure that reads the real home's local skills; it is unrelated to this plan

## Decision Log

- 2026-12-06: Transcript locate/parse stays out of this plan. The capability and adapter wrappers
  already exist; moving two hardcoded paths into the providers is an independent quick change.
- 2026-12-06: No dependency on Capability-Derived Resource Targeting or provider delivery binding
  (`7k3m9qd`): core hooks install through `manifest.tsv`, not packages. The OpenCode plan (`8tmvbh4c`) installs its plugin the
  same way, so it does not need `7k3m9qd` either.
- 2026-12-06: Push-guard, write-scope, native write boundary, and `ask` support come from a
  `safeguards` adapter group the provider's own code answers, and agent-shell environment from its
  `agentShell` adapter. The sandbox fact is computed from the resolved rows, not declared, because
  a person can turn Claude's sandbox off with `sandbox-shell`. Codex's `perCommandAsk: false` is
  not reused: Codex renders ask rules as `prompt`, and Capability-Derived Resource Targeting already
  owns reconciling that field.
- 2026-12-06: Entries name their provider in code instead of reading a generated file, and Codex
  `permission-check.mjs` keeps spawning the guard for its timeout and crash isolation.
- 2026-12-06: The in-process bridge helper and its stub-host conformance test stay in this plan,
  as the requested scope says, even though OpenCode is the first consumer; the OpenCode plan may
  adjust the helper against the real plugin API.
- 2026-12-06: The floor keys `delete-files` on the OS sandbox alone: the write-scope check sees file
  tools only, so it cannot bound shell `rm` (raised by the OpenCode plan session).
- 2026-12-06: The owner chose fail-closed crash handling: a safeguard entry that throws answers
  `ask` (`deny` on Codex) instead of no answer, because on Claude a crashed push guard otherwise
  leaves only the git `pre-push` backstop, which misses branch moves.
- 2026-12-06: The owner chose to make "Agents Fix Their Own Pull Requests on Any Harness"
  (`f0jwe76j`) depend on this plan, so every harness it claims runs the push guard first.
- 2026-12-07 (promotion): Gemini removal landed in `265a286e`, so the task to delete leftover
  Gemini advice is dropped; a grep in Validation keeps it from returning. "Audit Global Agent
  Permissions Management" (`permva27`) and Capability-Derived Resource Targeting say the Codex
  static renderer skips ask rules; `renderCodexRules` renders them as `prompt`. This plan relies on
  the code, and the drift in those plans is theirs to correct.
- 2026-12-07 (execution): Hook crash behavior checked against the docs and source: on Claude
  (code.claude.com/docs/en/hooks, non-blocking error) and on Codex (codex-rs/hooks
  pre_tool_use.rs, generic non-zero arm) a PreToolUse command hook that exits non-zero with no
  output lets the call proceed. That is why every entry now fails closed itself; the finding is
  recorded under "Fail closed" in docs/internal/hooks-internals.md.
- 2026-12-07 (execution): The `claude-pretooluse` protocol keeps one shell tool-name list for both
  Claude and Codex (`Bash`, `exec_command`, `shell`, `local_shell`, `bash`) instead of the
  per-provider lists the design table shows. Codex's own PermissionRequest matcher lists `Bash`, so
  narrowing Codex to its other names could switch its guard off, and narrowing Claude would change
  an existing decision assertion the Validation section requires to stay unchanged. The list lives
  in each entry's settings, so a provider can still narrow its own later.
- 2026-12-07 (execution): The protocol reads `dangerouslyDisableSandbox` for both harnesses, as the
  old shared hook did. Codex never sends it, so the characterization set records the sandbox-bypass
  cases for Claude only.
- 2026-12-07 (execution): Claude's core ships in the "base" bundle (`claude:safeguards`), like
  `claude:git-hooks`, because Claude's base settings register the write-scope entry whatever bundles
  are selected; every Claude permissions render also copies it beside that entry
  (`ensureClaudePermissionHookAssets`). Codex's core ships in "hooks" (`codex:safeguards`) with
  the entries that load it. Validator passes 1 and 2 found a base-only home, and one that removed
  the Hooks bundle, asking on every file access before this.
- 2026-12-07 (execution): Ask-to-deny refusal wording carries a structured `refusal` on core asks
  ({ lead, scope, instead }) so Codex's denials keep their old sentences with the harness name
  supplied by the entry; the wording lives in a shared `answer.mjs` that the bridge also uses.
- 2026-12-07 (execution): The repo-write-boundary coverage check is `safeguardCoverageError` in
  scripts/harnesses/safeguard-floor.mjs, run over every registered provider by
  scripts/test/safeguard-floor-check.mjs, rather than at registry load, so a bad provider fails CI
  without breaking every CLI command.
- 2026-12-07 (execution): The bridge context crosses a process boundary, so the shell identity
  check is named (`shellIdentity: 'environment' | 'none'`) instead of passed as a function.

- 2026-12-07 (base merge): Main's "Stop agents from approving their own way out of the sandbox"
  (#127) changed the old push guard and write-scope hooks this branch replaced. Its rules were
  ported into the core: transport-program options and local transport config ask before a push,
  any global `git` option before `push` drops the verified allow, `roborepo update` asks while
  unapproved policy changes are pending, both checks read the manifest only from the hook snapshot,
  and the write-scope check never approves writes into `.git`, ~/.ssh, a harness home, Claude's
  project settings, or `.mcp.json`. The harness-specific names (harness homes, Claude's settings
  files, `.mcp.json`) come from the entries as `harnessHomes` and `guardedProjectFiles`, so the core
  still names no harness; `appRoot` left the context. `globals/system/safeguards` joined
  POLICY_ENTRIES. Main's own push-guard and write-scope checks pass against the core, and the
  characterization set still matches all 58 recorded decisions.
- 2026-12-07 (review): The owner chose to fix two pull request review findings in this plan
  rather than separately. The write-scope check resolved a file path lexically before following
  links, so `<repo>/link/../x` with `link` pointing outside was allowed as inside the repo while
  the write landed outside; main's old hook had the same gap, and a fix on main would have touched
  the file this plan deletes. The core now judges a path holding `..` both as the OS walks it and
  as text (Claude Code's Write drops `x/..` first) and keeps the stricter answer, which tightens
  only paths where a link precedes `..`. Validator passes caught two loosening mistakes in the
  first versions (backslash split on POSIX, and judging only the OS reading); both are fixed. The in-process bridge's timeout now stops the core's whole
  process group on POSIX, so a `git` the core waits on does not outlive it, instead of leaving that
  to the OpenCode plan.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | The `safeguards.describe()` facts, the protocol a provider supplies, the bridge pattern and its trust rule |
| `docs/internal/hooks-internals.md` | Core and entry layout, one source for both homes, the fail-closed import, verified crash behavior |
| `docs/user/reference/claude-hooks.md` | How the floor tightens rules for a harness that lacks a safeguard, replacing per-harness advice |
| `docs/user/reference/codex-hooks.md` | The protected-branch push row: the guard now denies when it crashes or its core folder is missing |
