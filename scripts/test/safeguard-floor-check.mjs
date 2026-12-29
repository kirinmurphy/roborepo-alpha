#!/usr/bin/env node
// Proves the safeguard floor: a harness that lacks a safeguard renders the rows that rely on it at
// least `ask` (or `deny` where it cannot ask), and the floor never loosens a row. Uses synthetic
// providers for the gaps no registered harness has, and the registered ones for their own facts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBehaviors, claudePermissions } from "../harnesses/permissions-render.mjs";
import { applySafeguardFloor, safeguardCoverageError } from "../harnesses/safeguard-floor.mjs";
import { listHarnessProviders, getHarnessProvider } from "../harnesses/registry.mjs";
import { validateCapabilityAdapters } from "../harnesses/contract.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
const RANK = { allow: 0, ask: 1, deny: 2 };
const IDENTITY = ["github"];

// A provider whose safeguards are exactly `facts`; `agentShell: true` gives it the adapter group.
function synthetic(id, { agentShell = false, ...facts }) {
  return {
    id,
    manifest: { displayName: `Synthetic ${id}` },
    adapters: {
      safeguards: { describe: () => facts },
      ...(agentShell ? { agentShell: { envValue: () => undefined } } : {}),
    },
  };
}
const bucketsOf = (rows) => Object.fromEntries(rows.map((row) => [row.id, row.bucket]));
const rowOf = (rows, id) => rows.find((row) => row.id === id);

// A harness with none of the safeguards but its own outside-workspace rule.
const bare = synthetic("bare", { push: null, writeScope: null, nativeWriteBoundary: true, staticAsk: true, osSandbox: false });
const loosened = { "push-code": "allow", "delete-files": "allow", "merge-pull-requests": "allow", "rewrite-history": "allow" };
for (const agentIdentityProviders of [[], IDENTITY]) {
  const label = agentIdentityProviders.length ? "identity on" : "identity off";
  const rows = resolveBehaviors(manifest, loosened, { agentIdentityProviders, provider: bare });
  const buckets = bucketsOf(rows);
  for (const id of ["push-code", "delete-files", "merge-pull-requests", "rewrite-history"]) {
    assert.equal(buckets[id], "ask", `${label}: a person's allow on ${id} renders ask without the safeguard`);
    assert.match(rowOf(rows, id).safeguardNote, /^Synthetic bare: at least ask, because /, `${label}: ${id} says why`);
  }
  // Without the push guard the identity lift does not apply: these keep their defaults.
  assert.equal(buckets["post-to-github"], "ask", `${label}: post-to-github keeps its default`);
  assert.equal(buckets["read-and-reply-on-github"], "deny", `${label}: read-and-reply-on-github keeps its default`);
  // push-code renders a real static ask rule: no hook decides it here.
  assert.equal(rowOf(rows, "push-code").askDecidedByHook, false, `${label}: push-code is not left to a hook`);
  const rules = claudePermissions(manifest, { behaviors: loosened }, { agentIdentityProviders, provider: bare });
  assert.ok(rules.ask.includes("Bash(git push:*)"), `${label}: push-code renders a static ask rule`);
  assert.ok(!rules.allow.includes("Bash(git push:*)"), `${label}: no allow rule for push-code`);
  assert.ok(rules.ask.includes("Bash(rm:*)"), `${label}: delete-files renders ask`);
  // With no override, the defaults (not the identity buckets) hold.
  const plain = bucketsOf(resolveBehaviors(manifest, {}, { agentIdentityProviders, provider: bare }));
  assert.equal(plain["post-to-github"], "ask", `${label}: post-to-github default`);
  assert.equal(plain["read-and-reply-on-github"], "deny", `${label}: read-and-reply-on-github default`);
  assert.equal(plain["push-code"], "ask", `${label}: push-code default`);
}

// A harness that cannot express ask gets deny wherever the floor requires ask.
const noAsk = synthetic("no-ask", { push: null, writeScope: null, nativeWriteBoundary: true, staticAsk: false, osSandbox: false });
{
  const buckets = bucketsOf(resolveBehaviors(manifest, loosened, { agentIdentityProviders: IDENTITY, provider: noAsk }));
  for (const id of ["push-code", "delete-files", "merge-pull-requests", "rewrite-history"]) {
    assert.equal(buckets[id], "deny", `a harness that cannot ask renders ${id} as deny`);
  }
  // post-to-github's restored default is ask, which such a harness would run unprompted.
  assert.equal(buckets["post-to-github"], "deny", "a harness that cannot ask renders post-to-github's ask default as deny");
}

// A push guard that runs only as a bridge never lifts push-code: the host may fail to load it.
const bridged = synthetic("bridged", { push: "bridge", writeScope: "bridge", nativeWriteBoundary: true, staticAsk: true, osSandbox: true, agentShell: true });
for (const agentIdentityProviders of [[], IDENTITY]) {
  const rows = resolveBehaviors(manifest, {}, { agentIdentityProviders, provider: bridged });
  assert.equal(rowOf(rows, "push-code").bucket, "ask", "a bridge-only push guard keeps push-code at ask");
  assert.equal(rowOf(rows, "push-code").askDecidedByHook, false, "a bridge-only push guard clears askDecidedByHook");
  assert.ok(claudePermissions(manifest, {}, { agentIdentityProviders, provider: bridged }).ask.includes("Bash(git push:*)"), "a bridge-only push guard renders the static ask rule");
  assert.match(rowOf(rows, "push-code").safeguardNote, /only as a plugin/, "the note says the guard is a plugin");
}

// A write-scope hook does not bound shell `rm`: without a sandbox delete-files still asks.
const hookNoSandbox = synthetic("hook-no-sandbox", { push: "shell-hook", writeScope: "shell-hook", nativeWriteBoundary: false, staticAsk: true, osSandbox: false, agentShell: true });
{
  const rows = resolveBehaviors(manifest, {}, { provider: hookNoSandbox });
  assert.equal(rowOf(rows, "delete-files").bucket, "ask", "delete-files asks without a sandbox despite the write-scope hook");
  assert.match(rowOf(rows, "delete-files").safeguardNote, /no OS sandbox, so nothing bounds shell commands that delete or write outside the repo/, "the note says shell writes are unbounded");
  // A person who already set Delete files stricter keeps their bucket and still gets the note.
  for (const bucket of ["ask", "deny"]) {
    const strict = rowOf(resolveBehaviors(manifest, { "delete-files": bucket }, { provider: hookNoSandbox }), "delete-files");
    assert.equal(strict.bucket, bucket, `Delete files at ${bucket} keeps it`);
    assert.equal(strict.floorFrom, undefined, `Delete files at ${bucket} is not raised`);
    assert.equal(strict.safeguardNote, "Synthetic hook-no-sandbox: it has no OS sandbox, so nothing bounds shell commands that delete or write outside the repo.", `Delete files at ${bucket} still says shell writes are unbounded`);
  }
}

// The contract check: repo-write-boundary needs a sandbox, a shell-hook write-scope check, or a
// native rule. A bridge-only write-scope check does not count.
const defaultRows = resolveBehaviors(manifest, {});
for (const provider of listHarnessProviders().filter((p) => p.manifest.capabilities.includes("permissions"))) {
  assert.equal(safeguardCoverageError(provider, defaultRows), null, `${provider.id} covers repo-write-boundary`);
  assert.ok(provider.adapters.safeguards, `${provider.id} describes its safeguards`);
  validateCapabilityAdapters(provider.manifest.capabilities, provider.adapters);
}
for (const writeScope of [null, "bridge"]) {
  const uncovered = synthetic(`uncovered-${writeScope}`, { push: "shell-hook", writeScope, nativeWriteBoundary: false, staticAsk: true, osSandbox: false });
  assert.match(safeguardCoverageError(uncovered, defaultRows) ?? "", /cannot enforce repo-write-boundary/, `rejects a provider whose write scope is ${writeScope ?? "absent"}`);
}
assert.throws(() => validateCapabilityAdapters([], { safeguards: {} }), /safeguards\.describe/, "a safeguards group needs describe()");

// Claude with its shell sandbox switched off loses the bound on `rm`.
{
  const claude = getHarnessProvider("claude");
  const rows = resolveBehaviors(manifest, { "sandbox-shell": "deny" }, { provider: claude });
  assert.equal(rowOf(rows, "delete-files").bucket, "ask", "Claude without its sandbox renders delete-files ask");
  assert.match(rowOf(rows, "delete-files").safeguardNote, /^Claude Code: at least ask/, "with a note naming Claude");
  assert.ok(claudePermissions(manifest, { behaviors: { "sandbox-shell": "deny" } }, { provider: claude }).ask.includes("Bash(rm:*)"), "the rendered rules ask for rm");
}

// OpenCode runs the push guard and write scope only through its plugin's bridge and has no OS
// sandbox, so on its defaults the floor keeps push, delete, and GitHub writes at ask whatever the
// identity, with a note on each; nothing renders looser than the plain default.
{
  const opencode = getHarnessProvider("opencode");
  assert.equal(safeguardCoverageError(opencode, resolveBehaviors(manifest, {})), null, "OpenCode's external_directory rule covers repo-write-boundary");
  for (const agentIdentityProviders of [[], IDENTITY]) {
    const rows = resolveBehaviors(manifest, {}, { agentIdentityProviders, provider: opencode });
    assert.equal(rowOf(rows, "push-code").bucket, "ask", "OpenCode push-code stays ask");
    assert.equal(rowOf(rows, "push-code").askDecidedByHook, false, "OpenCode push-code ask is a real static rule");
    assert.equal(rowOf(rows, "post-to-github").bucket, "ask", "OpenCode post-to-github gets no identity lift");
    assert.equal(rowOf(rows, "read-and-reply-on-github").bucket, "deny", "OpenCode read-and-reply-on-github gets no identity lift");
    assert.equal(rowOf(rows, "delete-files").bucket, "ask", "OpenCode delete-files is at least ask without a sandbox");
    assert.match(rowOf(rows, "delete-files").safeguardNote, /^OpenCode: at least ask/, "with a note naming OpenCode");
    assert.equal(rowOf(rows, "merge-pull-requests").bucket, "deny", "merge-pull-requests keeps its deny");
    assert.equal(rowOf(rows, "rewrite-history").bucket, "deny", "rewrite-history keeps its deny");
  }
  const lowered = resolveBehaviors(manifest, { "merge-pull-requests": "allow", "rewrite-history": "allow" }, { provider: opencode });
  assert.equal(rowOf(lowered, "merge-pull-requests").bucket, "ask", "a person's allow on merge-pull-requests is floored to ask on OpenCode");
  assert.equal(rowOf(lowered, "rewrite-history").bucket, "ask", "a person's allow on rewrite-history is floored to ask on OpenCode");
}

// Claude and Codex, on their defaults with and without the identity, are not tightened.
for (const provider of listHarnessProviders().filter((p) => p.id === "claude" || p.id === "codex")) {
  for (const agentIdentityProviders of [[], IDENTITY]) {
    const floored = resolveBehaviors(manifest, {}, { agentIdentityProviders, provider });
    const plain = resolveBehaviors(manifest, {}, { agentIdentityProviders });
    assert.deepEqual(bucketsOf(floored), bucketsOf(plain), `${provider.id} defaults are untouched by the floor`);
    // A provider's own row note (Codex's credential list) is the only note a default row carries.
    const noted = floored.filter((row) => row.safeguardNote);
    assert.deepEqual(noted.map((row) => row.id), provider.id === "codex" ? ["read-secrets"] : [], `${provider.id} defaults carry no floor note`);
    assert.ok(noted.every((row) => !row.floorFrom), "a provider note never changes a bucket");
  }
}

// A provider note joins the row's other reasons and never moves its bucket.
{
  const rows = resolveBehaviors(manifest);
  const facts = { push: "shell-hook", writeScope: "shell-hook", nativeWriteBoundary: true, staticAsk: true, osSandbox: true, agentShell: true, notes: { "read-secrets": "it reads differently" } };
  const noted = applySafeguardFloor(rows, facts, { harness: "Stub", unlifted: (row) => row.bucket });
  const row = rowOf(noted, "read-secrets");
  assert.equal(row.safeguardNote, "Stub: it reads differently.");
  assert.equal(row.bucket, rowOf(rows, "read-secrets").bucket);
}

// Never looser: every row, every combination of safeguard facts, every bucket a person can set,
// identity on and off.
const mechanisms = ["shell-hook", "bridge", null];
let combinations = 0;
for (const push of mechanisms) for (const writeScope of mechanisms) for (const nativeWriteBoundary of [false, true])
  for (const staticAsk of [false, true]) for (const osSandbox of [false, true]) for (const agentShell of [false, true]) {
    const provider = synthetic("any", { push, writeScope, nativeWriteBoundary, staticAsk, osSandbox, agentShell });
    for (const bucket of ["allow", "ask", "deny"]) for (const agentIdentityProviders of [[], IDENTITY]) {
      const overrides = Object.fromEntries(manifest.behaviors.map((b) => [b.id, bucket]));
      for (const set of [{}, overrides]) {
        const floored = resolveBehaviors(manifest, set, { agentIdentityProviders, provider });
        const plain = resolveBehaviors(manifest, set, { agentIdentityProviders });
        floored.forEach((row, i) => {
          assert.ok(RANK[row.bucket] >= RANK[plain[i].bucket], `the floor loosened ${row.id} from ${plain[i].bucket} to ${row.bucket}`);
        });
        combinations += 1;
      }
    }
  }

console.log(`safeguard floor: tightens rows a missing safeguard leaves unsafe, never loosens (${combinations} combinations)`);
