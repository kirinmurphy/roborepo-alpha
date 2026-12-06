---
id: cngtkkqx
next_action: Decide the two open questions (should safeguard hooks fail closed when they crash, and should PR autofix f0jwe76j wait for this plan), then run /plan-promote on this plan.
blocked_by: []
depends_on: []
related: ["harness-capability-derived-resource-targeting", "7k3m9qd", "f0jwe76j", "permva27", "wjlt1zvf"]
reviewed_commit: 89384654c8f92a4e1014619bea6e4f4302b78c20
worktree:
---

# Safeguards Run on Every Harness

## Summary

RoboRepo's agent safeguards only run on harnesses that speak Claude's hook dialect. The push
guard and the write-scope check read Claude-shaped JSON on stdin and answer with Claude-shaped
JSON. Codex gets the push guard only because it copied that shape. A harness with another hook
protocol, or with hooks that are in-process code modules instead of shell commands, gets no
safeguards at all, and nothing in the permission output changes to make up for it.

This plan does three things, in order:

1. **Split the decision logic from the hook protocol.** One harness-neutral core decides; each
   provider supplies the protocol that turns its harness's hook input into a normalized request
   and turns the core's decision back into the harness's answer. Claude and Codex keep identical
   behavior, proved by characterization tests written before the refactor.
2. **Define the in-process bridge pattern** for harnesses whose hooks are code modules (OpenCode
   first): a RoboRepo-owned module that calls the core and fails closed. The static trusted
   registry stays the execution boundary.
3. **Add a declarative safeguard floor.** Each provider declares which safeguards it can enforce.
   The permission renderer tightens the rendered rules wherever one is missing, instead of a
   hand-written note telling the user to change a setting.

The OpenCode provider plan depends on this one. No new harness is added here.

## Context

### Why this exists

Each safeguard exists to stop a specific agent mistake:

| Safeguard | Stops | Runs on today |
| --- | --- | --- |
| Push guard (`protected-branch-push.mjs`) | Pushes to protected branches, force pushes, branch moves, unreviewed forge CLI writes | Claude, Codex |
| Write-scope check (`repo-write-scope.mjs`) | File reads and writes outside the current checkout and temp locations | Claude only (Codex uses its OS sandbox instead) |
| OS sandbox (rendered into harness config) | Shell commands touching paths outside the workspace | Claude, Codex |
| Agent-shell environment (`GIT_CONFIG_KEY_n`, `GH_CONFIG_DIR`) | Pushes under the person's own identity; pushes that skip the git `pre-push` backstop | Claude, Codex |

The Gemini provider got none of the four, and the only compensation was a sentence in the
`delete-files` permission description and in `docs/user/reference/claude-hooks.md` asking the
user to set file deletion to ask. Gemini is being removed in a separate change, but the next
harness, OpenCode V2, has no OS sandbox and runs its hooks as in-process TS/JS plugins. Without
this groundwork it would arrive in the same state.

### Current state

Facts below were read from the code at commit `89384654`.

**Push guard.**

- Two byte-identical copies, 2,192 lines each: `globals/system/hooks/claude/protected-branch-push.mjs`
  and `globals/harnesses/codex/hooks/protected-branch-push.mjs`. Two tests assert the copies are
  identical (`scripts/test/protected-branch-push-check.mjs`, `scripts/test/forge-provider-parity-check.mjs`).
- `manifests/platform/manifest.tsv` copies each folder into the harness home; the hook is
  registered in `globals/harnesses/claude/hooks-claude.json` and `globals/harnesses/codex/hooks-codex.json`.
- About 30 lines are I/O: `readHookInput()` parses stdin, and the main block prints
  `hookSpecificOutput.permissionDecision`. The rest is decision logic, already exported as
  `decideHookInput(input)`. That logic is harness-neutral in intent but not pure: it runs `git`,
  reads the environment and files, and requires an executable git `pre-push` backstop before it
  allows a push.
- The file imports only Node built-ins because it runs as a standalone copy in the harness home,
  with no repository modules beside it.
- Harness-specific behavior is mixed into the logic. The file decides it is Codex's copy from
  its parent folder name (`forCodex`, line 347) and then turns every `ask` into `deny`, because a
  Codex `PreToolUse` hook cannot answer `ask`. The accepted tool names (`Bash`, `exec_command`,
  `shell`, `local_shell`, `bash`) and field names (`tool_input`/`toolInput`, `command`/`cmd`)
  cover both harnesses in one list.
- Codex's `permission-check.mjs` spawns the sibling push guard to verify a push before approving
  it, and denies on a timeout, crash, or unparsable result.

**Write-scope check.** `globals/harnesses/claude/hooks/repo-write-scope.mjs` (336 lines), Claude
only. It reads `tool_input.file_path`, `tool_name`, and `cwd`, and finds the permission manifest by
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

**Permission rendering.** `scripts/harnesses/permissions-render.mjs` holds the Claude and Codex
renderers; `scripts/cli/permissions-render.mjs` orchestrates them from the shared permission
source `manifests/inventory/agent-permissions.json`. Per-harness notes already surface in three
places (the row data, `roborepo config status`, and the onboarding wizard), checked by
`scripts/test/permission-harness-notes-check.mjs`.

**Trust boundary.** `scripts/harnesses/registry.mjs` is a static registry of RoboRepo-owned
adapters. A workspace can enable a known provider but never name a module to run. Hook scripts are
trusted because RoboRepo installs them from its own files; Codex additionally requires the person
to review each hook, keyed by the hook's exact command text and its position in `hooks.json`.

## Goals

- The push guard and write-scope decisions live in one harness-neutral core with one source file
  each; the second push-guard copy goes away.
- A provider adds safeguard support by supplying a hook protocol, not by forking decision logic.
- Claude and Codex make the same decisions before and after the refactor, for every case the
  characterization corpus covers, and keep their installed hook command text unchanged.
- A harness whose hooks are in-process code modules can call the core through a RoboRepo-owned
  bridge that fails closed.
- Every provider declares which safeguards it enforces, and the rendered permissions tighten
  automatically where one is missing. No safeguard is ever loosened by this mechanism.
- The person can see, in the existing per-harness note surfaces, which rules were tightened for a
  harness and why.

## Non-goals

- Adding any new harness. The OpenCode provider and its plugin are a separate plan that depends on
  this one.
- Designing for the Gemini provider, which is being removed in parallel.
- Moving transcript lookup behind providers. `scripts/harnesses/transcript-locate.mjs` hardcodes
  the Claude and Codex transcript folders, but the `telemetry-transcripts` capability and adapter
  wrappers already exist; moving the two paths and the `harness === "codex"` branch into the
  providers is a small, independent change, delivered on its own.
- Package resource targeting (`harness-capability-derived-resource-targeting`) and plugin-shaped
  package delivery (`7k3m9qd`). The core hooks are installed by `manifest.tsv`, not by packages.
- Making the decision logic pure. It keeps running `git` and reading files; harness neutrality is
  the goal, not purity.
- Changing what any safeguard allows or denies on Claude or Codex, except through the explicit
  decision in Open questions.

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
  Floor["Safeguard floor<br/>(permission renderer)"] -.tightens static rules where a<br/>safeguard is not declared.-> Harness
```

### The core

The core is a small set of ES modules under one source folder (for example
`globals/system/safeguards/`), importing only Node built-ins so it still runs as installed files in
a harness home. It exposes one function per safeguard, taking a normalized request and returning a
normalized decision:

```js
// Request
{ kind: "shell" | "file-read" | "file-write",
  command,          // shell: the command string (arrays already shell-quoted)
  filePath,         // file kinds
  cwd,
  sandboxBypassRequested }  // shell: the harness asked to run outside its sandbox

// Decision
{ decision: "allow" | "ask" | "deny" | "defer", reason }
```

`defer` means "no opinion; the harness's own rules decide", which is what printing nothing means
today. The core never knows which harness called it. The `ask` → `deny` conversion and the
tool-name list move out of the core into the protocol.

### Protocols

A provider names its protocol and its abilities in its manifest. Claude and Codex share one
protocol, `claude-pretooluse`, differing only in whether the harness accepts `ask`:

| Provider | Protocol | Accepts `ask` from a hook | Tool names |
| --- | --- | --- | --- |
| Claude | `claude-pretooluse` | yes | `Bash`, `Read`, `Write`, `Edit` |
| Codex | `claude-pretooluse` | no (`ask` renders as `deny`) | `exec_command`, `shell`, `local_shell`, `bash` |

The protocol entry is a thin file installed at today's path and file name
(`<home>/hooks/protected-branch-push.mjs`), so the command text in `hooks-claude.json` and
`hooks-codex.json` is unchanged and Codex keeps its existing hook review. The entry learns its
provider from a small generated sidecar installed beside it instead of from its folder name.
`permission-check.mjs` imports the core directly rather than spawning the push guard.

### In-process bridge pattern

For a harness whose hooks are JS modules, the provider ships a RoboRepo-owned module that the
harness loads. This plan defines the pattern and its conformance test; the OpenCode plan builds
the first real one.

- The bridge imports the core from the installed safeguard folder, translates the host's event
  into a request, and translates the decision into the host's answer.
- Any thrown error, timeout, or unreadable request becomes `deny` with a reason naming RoboRepo.
- The bridge is RoboRepo code installed from RoboRepo files. Its location comes from the provider
  adapter in the static registry, never from workspace or package config.
- A bridge never replaces the floor: if the host fails to load it, the static rules rendered by
  the floor still ask before a push.

### Safeguard floor

Each provider manifest gains a `safeguards` block:

```json
"safeguards": {
  "pushGuard": true,
  "writeScope": false,
  "osSandbox": true,
  "agentShellEnv": true
}
```

The contract check rejects a declaration the provider cannot back: `pushGuard` or `writeScope`
without a protocol, `agentShellEnv` without the `agentShell` adapter group.

Permission rows are the behaviors in `manifests/inventory/agent-permissions.json`, each set to
`allow`, `ask`, or `deny`. One shared function runs on those rows before each provider's renderer
and only ever moves a row toward `ask` or `deny`. `push-code` already defaults to `ask`, and the
push guard approves the pushes it verifies; the floor makes sure a harness without the guard never
receives `allow` for it, even when the person set `allow`:

| Missing safeguard | Rows tightened | To |
| --- | --- | --- |
| `pushGuard` or `agentShellEnv` | `push-code` (`git push`) | `ask`, or `deny` where the provider's static rules cannot express `ask` |
| `osSandbox` and `writeScope` both | `delete-files` (`rm`, `git rm`) | `ask` |
| `osSandbox` and `writeScope` both | `repo-write-boundary` (writes outside the current repo) | `ask` |

A row the person set stricter than the floor stays as they set it. Each tightened row carries a
note, shown in the existing per-harness note surfaces, naming the harness and the missing
safeguard. The hand-written "Gemini runs neither the sandbox nor the hook" sentences are removed
once the floor produces the same result.

Expected declarations after this plan:

| Provider | `pushGuard` | `writeScope` | `osSandbox` | `agentShellEnv` | Floor tightens |
| --- | :-: | :-: | :-: | :-: | --- |
| Claude | ✓ | ✓ | ✓ | ✓ | nothing |
| Codex | ✓ | – | ✓ | ✓ | nothing (the sandbox covers write scope) |

A synthetic provider declaring nothing proves the floor in tests.

## Implementation plan

- [ ] Characterize before touching code: build a decision corpus of shell and file requests
      (protected and unprotected pushes, force pushes, branch moves, forge CLI writes, sandbox
      bypass requests, reads and writes inside and outside the checkout, malformed input) and
      record each Claude and Codex decision from the current hooks, through the real stdin entry.
- [ ] Verify how Claude and Codex treat a hook that exits non-zero with no output, and record the
      result in `docs/internal/hooks-internals.md`.
- [ ] Extract the push decision and write-scope decision into the core folder with the normalized
      request and decision shapes; move tool-name handling and `ask` → `deny` into the
      `claude-pretooluse` protocol entry.
- [ ] Install one core folder per harness home from one source; replace the Codex copy and the
      byte-identity assertions with a single-source check; keep hook file names and command text.
- [ ] Point Codex `permission-check.mjs` at the core instead of spawning the push guard.
- [ ] Re-run the corpus and require identical decisions for Claude and Codex.
- [ ] Add the `safeguards` manifest block, the contract check, and the declarations for Claude
      and Codex.
- [ ] Add the floor function to permission rendering, its per-harness notes, and a synthetic
      provider test; remove the hand-written Gemini notes if Gemini still exists when this lands.
- [ ] Add the in-process bridge helper (request translation contract plus fail-closed wrapper)
      and a conformance test against a stub host.
- [ ] Apply the answer to the fail-closed question in Open questions.
- [ ] Update the docs listed under Documentation impact.

## Validation

- `scripts/test/protected-branch-push-check.mjs` and `scripts/test/repo-write-scope-check.mjs`
  pass unchanged in their assertions, apart from the single-source check that replaces the
  byte-identity assertion.
- The characterization corpus returns the same decision before and after the refactor for every
  case, on both Claude and Codex entries.
- `hooks-claude.json` and the generated `generated/codex/hooks.json` contain the same command text
  as at commit `89384654` (Codex hook review survives).
- A synthetic provider that declares no safeguards renders `git push` as `ask` (or `deny` when it
  cannot express `ask`), `delete-files` as `ask`, and outside-repo writes as `ask`, with notes in
  `roborepo config status` and the onboarding wizard.
- A property test over every permission row and every combination of declarations shows the floor
  never loosens a row.
- The stub-host conformance test shows the bridge denies on a thrown error, a timeout, and a
  malformed event, and allows only what the core allows.
- The contract check rejects a provider declaring `agentShellEnv` without an `agentShell` adapter.
- `install-drift-check.mjs`, `forge-provider-parity-check.mjs`, and
  `permission-harness-notes-check.mjs` pass. This touches hooks, permission rendering, and install
  outputs, so CI runs the full gate (`npm run check`) on the pull request.

## Risks

| Risk | Mitigation |
| --- | --- |
| Changing hook command text makes Codex ask the person to review every RoboRepo hook again | Keep entry file names and command text; validate the generated `hooks.json` text against today's |
| A subtle decision change slips through the refactor | Corpus recorded from the current hooks before any edit; identical results required |
| The installed core folder is missing or stale while the entry is present | The entry treats a failed core import like any other error (see Open questions); install drift check covers the folder |
| The floor loosens a row the person tightened | The floor only moves toward stricter values, proved by the property test |
| The bridge pattern is designed without a real host and does not fit OpenCode | Keep it to the request contract and fail-closed wrapper; the OpenCode plan adjusts it against the real plugin API |

## Open questions

1. **Should a shell hook fail closed when it crashes?** Today an uncaught error in the push guard
   ends with no answer, and on Claude no static rule then asks for `git push`.
   - Keep today's behavior: zero behavior change; a crash leaves only the git `pre-push` backstop,
     which misses branch moves.
   - Fail closed (recommended): the protocol entry catches any error and answers `ask` for shell
     requests (`deny` on Codex). A crash costs a prompt instead of an unguarded command. This is
     a deliberate change, made after characterization so it is the only difference.
2. **Should PR autofix (`f0jwe76j`) wait for this plan?** Its portable skill pushes "through the
   push guard", which is only true where the guard runs.
   - Add this plan to its `depends_on` (recommended): every harness it claims gets the guard first.
   - Keep it independent and scope its claims to Claude and Codex until this lands.

## Documentation impact

| Doc | Update |
| --- | --- |
| `docs/internal/harness-provider-interface.md` | The `safeguards` declaration, the protocol a provider supplies, the bridge pattern and its trust rule |
| `docs/internal/hooks-internals.md` | Core and protocol layout, one source for both homes, verified crash behavior, how `permission-check.mjs` reaches the core |
| `docs/user/reference/claude-hooks.md` | Replace the Gemini sentence with how the floor tightens rules for a harness that lacks a safeguard |
| `manifests/inventory/agent-permissions.json` | Remove the hand-written Gemini note from the `delete-files` description |
