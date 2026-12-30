// Pure agent-permission render core, extracted from scripts/cli/permissions-render.mjs so provider
// adapters (scripts/harnesses/{claude,codex}/index.mjs) can call it without importing
// scripts/cli/permissions-render.mjs directly — that module's top-level import of
// root-config-writes.mjs (used only by its orchestrator, renderPermissionsTo, never by the pure
// functions below) pulls in paths.mjs's registry-dependent half, which cycles back through
// registry.mjs into the importing provider itself. This module has zero such imports.
//
// Flat model: manifest.behaviors is a small list of named, pinned actions (write files, delete
// files, go online, commit code, push/pull/PRs) — each one resolves to a single deny/ask/allow
// bucket, same as an arbitrary command.

import os from "node:os";
import { codexCredentialPermissions } from "./codex/credential-permissions.mjs";
import { codexOmitsAllowRule } from "./codex/hook-approved-commands.mjs";
import { applySafeguardFloor, safeguardFacts } from "./safeguard-floor.mjs";
// The forge registry loads only provider data and modules/ code, so it adds no cycle back here.
import { providersWithCapability } from "../../modules/forge/registry.mjs";

export const PERMISSION_BLOCK_BEGIN = "# BEGIN GENERATED AGENT PERMISSIONS";
export const PERMISSION_BLOCK_END = "# END GENERATED AGENT PERMISSIONS";
const begin = PERMISSION_BLOCK_BEGIN;
const end = PERMISSION_BLOCK_END;

// Merge personal overrides (keyed by behavior id) on top of the manifest's default buckets for
// the small set of named behaviors. Returns a NEW array; never mutates the manifest's own
// behavior objects.
//
// `agentIdentityProviders` lists the forge providers (by id) whose agent identity package is on, so
// agent shells act on that provider as its bot. A behavior's `agentIdentityBucket` replaces its
// default bucket first when its `host` is one of them; personal overrides still win over both.
//
// `provider` is the harness the rows render for. When given, the safeguard floor then tightens the
// rows that harness's missing safeguards leave unsafe (safeguard-floor.mjs). Every render and every
// surface that shows a harness's buckets passes it; a caller listing rules for every bucket
// (claudeManagedRules) does not.
export function resolveBehaviors(manifest, overrides = {}, { agentIdentityProviders = [], provider = null } = {}) {
  const rows = (manifest.behaviors ?? []).map((b) => ({
    ...b,
    ...(b.pathsFrom === "temporaryLocations" ? { paths: temporaryLocationGlobs(manifest, "claude") } : {}),
    bucket: overrides[b.id] ?? (identityBucketApplies(b, agentIdentityProviders) ? b.agentIdentityBucket : undefined) ?? b.bucket,
  }));
  if (!provider) return rows;
  const defaults = new Map((manifest.behaviors ?? []).map((b) => [b.id, b.bucket]));
  return applySafeguardFloor(rows, safeguardFacts(provider, rows), {
    harness: provider.manifest?.displayName ?? provider.id,
    unlifted: (row) => overrides[row.id] ?? defaults.get(row.id),
  });
}

// A behavior tagged with a host lifts its bucket only under that provider's identity. One with no
// host (git push, which reaches whatever remote it names) lifts only when every provider with an
// agent account has its identity on, so a push to a host whose bot is off never loses its prompt.
export function identityBucketApplies(behavior, agentIdentityProviders = []) {
  if (!behavior.agentIdentityBucket || agentIdentityProviders.length === 0) return false;
  if (behavior.host) return agentIdentityProviders.includes(behavior.host);
  const all = providersWithCapability("agent-identity").map((provider) => provider.id);
  return all.length > 0 && all.every((id) => agentIdentityProviders.includes(id));
}

// The folders agents may use for temporary files: manifest.temporaryLocations, the one list that the
// read/write scopes, both shell sandboxes, the boundary hook, and the delete guard all read. Every
// entry names its cleanup, so nothing an agent writes there without a prompt is kept forever.
// Paths are folders, `~/`-anchored or absolute; `harness` keeps the entries that harness can reach.
export function temporaryLocationPaths(manifest, harness = null) {
  return (manifest.temporaryLocations ?? [])
    .filter((location) => !harness || (location.harnesses ?? []).includes(harness))
    .flatMap((location) => location.paths ?? []);
}

// The same folders as path-scoped rule globs. Claude is the only harness that renders path-scoped
// tool rules, so the read/write scopes use its entries.
export function temporaryLocationGlobs(manifest, harness = null) {
  return temporaryLocationPaths(manifest, harness).map((folder) => `${folder}/**`);
}

// Arbitrary (non-named) commands: manifest.commands.allow are the repo-tracked defaults (always
// "allow"), plus any personal additions/bucket changes from the override file's `commands` map.
export function resolveArbitraryCommands(manifest, commandOverrides = {}) {
  const byKey = new Map();
  for (const tokens of manifest.commands?.allow ?? []) {
    byKey.set(tokens.map(String).join(" "), { tokens, bucket: "allow" });
  }
  for (const [key, entry] of Object.entries(commandOverrides)) {
    byKey.set(key, { tokens: entry.tokens, bucket: entry.bucket });
  }
  return [...byKey.values()];
}

function quoteToml(value) {
  return JSON.stringify(String(value));
}

// Native prompt rules require an approval-capable session policy. Who answers is a separate setting,
// REVIEWER_LINE below.
// Claude-only behaviors render nothing for Codex, so their bucket must not change its policy.
function codexApprovalPolicy(behaviors, arbitraryCommands) {
  return behaviors.some((b) => b.bucket === "ask" && !b.claudeOnly) || arbitraryCommands.some((c) => c.bucket === "ask")
    ? "on-request"
    : "never";
}

function findBehavior(behaviors, id) {
  return behaviors.find((b) => b.id === id) ?? null;
}

// Filesystem write access derives from the write-files behavior specifically. "deny" or "ask"
// both mean Codex should stay read-only; only an explicit "allow" opens the workspace profile.
//
// This is also Codex's implementation of the platform's `repo-write-boundary` behavior. Codex has
// no per-write prompt hook equivalent to Claude's boundary hook; what it has is a permission
// profile whose writable area is the active workspace roots. The runtime workspace root is always
// included by Codex, and its provider adapter adds roots from the plans config for managed
// worktrees. Switching the boundary off ("allow") would imply a wider full-access profile, and
// that is deliberately NOT rendered here: opening the whole filesystem is a bigger step than
// turning off a prompt, and should be an explicit Codex-side choice rather than a side effect of a
// permissions toggle.
function codexSandboxMode(behaviors) {
  const writeFiles = findBehavior(behaviors, "write-files");
  return writeFiles?.bucket === "allow" ? "workspace-write" : "read-only";
}

// Network access derives from the go-online behavior, Codex's on/off switch. Claude's shell sandbox
// reads the separate network-hosts list instead (scripts/harnesses/claude/sandbox-settings.mjs).
function codexNetworkAccess(behaviors) {
  return findBehavior(behaviors, "go-online")?.bucket === "allow";
}

function renderCodexProfile(behaviors, workspaceRoots = [], writablePaths = [], credentials = { paths: [] }, readOnly = false, agentIdentityProviders = []) {
  const roots = [...new Set(workspaceRoots.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()))];
  const writable = readOnly ? [] : [...new Set(writablePaths)];
  const profile = readOnly ? "managed-read-only" : "managed-workspace";
  const lines = [
    `default_permissions = ${quoteToml(profile)}`,
    "",
    `[permissions.${profile}]`,
    `extends = ${quoteToml(readOnly ? ":read-only" : ":workspace")}`,
  ];

  if (!readOnly && roots.length > 0) {
    lines.push("", `[permissions.${profile}.workspace_roots]`);
    for (const root of roots) lines.push(`${quoteToml(root)} = true`);
  }

  if (writable.length || credentials.paths.length) {
    lines.push("", `[permissions.${profile}.filesystem]`);
    for (const item of writable) lines.push(`${quoteToml(item)} = "write"`);
    for (const credential of credentials.paths) lines.push(`${quoteToml(credential)} = "deny"`);
  }

  // A bot identity needs the network to reach its host; the domains come from its package.
  const networkOn = !readOnly && (agentIdentityProviders.length > 0 || codexNetworkAccess(behaviors));
  lines.push("", `[permissions.${profile}.network]`, `enabled = ${networkOn ? "true" : "false"}`);
  return lines;
}

// Codex's own default can send approval requests to its automatic reviewer, so the block names the
// person. A value the user set wins, and the block then carries none: TOML refuses a repeated key.
const REVIEWER_LINE = `approvals_reviewer = "user"`;

function setsReviewer(text) {
  let depth = 0;
  // A line inside a multi-line string is text, whatever it looks like.
  for (const line of text.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '""').split("\n")) {
    if (depth <= 0 && /^\s*\[/.test(line)) return false; // the first table ends the top level
    if (depth <= 0 && /^\s*(["']?)approvals_reviewer\1\s*=/.test(line)) return true;
    depth += bracketDelta(line);
  }
  return false;
}

function renderCodexPermissionBlock(behaviors, arbitraryCommands, { statesReviewer, workspaceRoots = [], writablePaths = [], agentIdentityProviders = [], platform = process.platform } = {}) {
  const sandboxMode = codexSandboxMode(behaviors);
  const lines = [begin, "# Source: manifests/inventory/agent-permissions.json", `approval_policy = ${quoteToml(codexApprovalPolicy(behaviors, arbitraryCommands))}`];
  if (statesReviewer) lines.push(REVIEWER_LINE);

  const credentials = codexCredentialPermissions(behaviors, { platform });
  lines.push(...credentials.notes.map((note) => `# roborepo credential: ${note}`));
  if (sandboxMode === "workspace-write" || credentials.paths.length) {
    lines.push(...renderCodexProfile(behaviors, workspaceRoots, writablePaths, credentials, sandboxMode === "read-only", agentIdentityProviders));
  } else {
    lines.push(`default_permissions = ${quoteToml(":read-only")}`);
  }

  return `${[...lines, end].join("\n")}\n`;
}

// Keys and tables the generated block owns, in this format and the older CODEX PERMISSIONS one.
const OWNED_ROOT_KEYS = new Set(["approval_policy", "default_permissions", "sandbox_mode"]);
export const ownedTable = (name) => name === "sandbox_workspace_write" || name === "permissions" || name.startsWith("permissions.");

// TOML requires top-level keys before the first table, and this block carries tables, so the block
// sits exactly where another tool adds a new top-level key. Codex placed the user's `notify` hook
// inside it that way, and replacing the block wholesale deleted it. Whatever the block did not
// generate is returned so the caller can keep it: top-level lines go above the block, tables below.
function foreignBlockContent(oldBlock) {
  const root = [];
  const tables = [];
  let section = null; // null: top level; { owned, lines }: inside a table
  let continuation = null; // fate of the lines of a multi-line value still open
  let depth = 0;
  for (const line of oldBlock.split("\n")) {
    const trimmed = line.trim();
    if (continuation) {
      if (continuation.keep) continuation.into.push(line);
      depth += bracketDelta(line);
      if (depth <= 0) continuation = null;
      continue;
    }
    if (trimmed === begin || trimmed === end || trimmed.startsWith("# BEGIN GENERATED") || trimmed === "# Source: manifests/inventory/agent-permissions.json" || trimmed.startsWith("# roborepo credential: ")) continue;
    if (!section && trimmed === REVIEWER_LINE) continue;
    const header = trimmed.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (header) {
      const name = header[1].replace(/"/g, "");
      section = { owned: ownedTable(name), lines: [line] };
      if (!section.owned) tables.push(section);
      continue;
    }
    if (!trimmed) {
      if (section && !section.owned) section.lines.push(line);
      continue;
    }
    const key = trimmed.match(/^([A-Za-z0-9_.-]+|"[^"]+")\s*=/)?.[1]?.replace(/"/g, "");
    const keep = section ? !section.owned : !(key && OWNED_ROOT_KEYS.has(key));
    const into = section ? section.lines : root;
    if (keep) into.push(line);
    depth = bracketDelta(line);
    if (key && depth > 0) continuation = { keep, into };
  }
  return {
    root,
    tables: tables.map((table) => table.lines.join("\n").replace(/\n+$/, "")),
  };
}

// Net [ minus ] outside quoted strings, to follow a multi-line array to its closing bracket.
function bracketDelta(line) {
  let delta = 0;
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") break;
    else if (ch === "[") delta += 1;
    else if (ch === "]") delta -= 1;
  }
  return delta;
}

export function renderCodexConfig(current, behaviors, arbitraryCommands, target, options = {}) {
  const renderBlock = (statesReviewer) => renderCodexPermissionBlock(behaviors, arbitraryCommands, { ...options, statesReviewer });
  // The block usually ends inside a table, and a line below it then belongs to that table.
  const endsTopLevel = /^\[/m.test(renderBlock(false));
  const oldBegin = "# BEGIN GENERATED CODEX PERMISSIONS";
  const oldEnd = "# END GENERATED CODEX PERMISSIONS";
  const start = current.includes(begin) ? current.indexOf(begin) : current.indexOf(oldBegin);
  const markerEnd = current.includes(begin) ? end : oldEnd;
  const finish = current.indexOf(markerEnd);

  if (start !== -1 || finish !== -1) {
    if (start === -1 || finish === -1 || finish < start) {
      throw new Error(`malformed generated permissions block in ${target}`);
    }
    const afterEnd = finish + markerEnd.length;
    const suffix = current.slice(afterEnd).replace(/^\n*/, "\n");
    const foreign = foreignBlockContent(current.slice(start, finish));
    const above = foreign.root.length ? `${foreign.root.join("\n")}\n` : "";
    const below = foreign.tables.length ? `\n${foreign.tables.join("\n")}\n` : "";
    const head = `${current.slice(0, start)}${above}`;
    const userSets = setsReviewer(endsTopLevel ? head : `${head}${below}${suffix}`);
    return `${head}${renderBlock(!userSets)}${below}${suffix}`;
  }

  const stripped = current
    .replace(/^approval_policy\s*=.*\n/m, "")
    .replace(/^sandbox_mode\s*=.*\n/m, "")
    .replace(/\n?\[sandbox_workspace_write\]\nnetwork_access\s*=.*\n/m, "\n");

  const block = renderBlock(!setsReviewer(stripped));
  const marker = /^model_reasoning_effort\s*=.*\n/m;
  const match = marker.exec(stripped);
  if (!match) {
    return `${block}\n${stripped}`;
  }

  const insertAt = match.index + match[0].length;
  return `${stripped.slice(0, insertAt)}${block}\n${stripped.slice(insertAt).replace(/^\n+/, "")}`;
}

function renderCodexRule(pattern, decision) {
  const formattedPattern = `[${pattern.map((item) => JSON.stringify(String(item))).join(", ")}]`;
  return `prefix_rule(pattern=${formattedPattern}, decision=${JSON.stringify(decision)})`;
}

// Command buckets map to native rules. Omitting an ask rule would let in-workspace commands
// fall through without an explicit approval requirement. Some behaviors render no allow rule, so an
// escalation request for them is not ignored (codex/hook-approved-commands.mjs).
export function renderCodexRules(manifest, overrides = {}, { agentIdentityProviders = [], provider = null } = {}) {
  const behaviors = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders, provider });
  const arbitraryCommands = resolveArbitraryCommands(manifest, overrides.commands);
  const lines = [];
  for (const b of behaviors) {
    if (b.kind !== "commands") continue;
    if (b.bucket === "allow" && codexOmitsAllowRule(b.id)) continue;
    const decision = b.bucket === "deny" ? "forbidden" : b.bucket === "ask" ? "prompt" : "allow";
    for (const pattern of b.commands ?? []) lines.push(renderCodexRule(pattern, decision));
  }
  for (const c of arbitraryCommands) {
    lines.push(renderCodexRule(c.tokens, c.bucket === "deny" ? "forbidden" : c.bucket === "ask" ? "prompt" : "allow"));
  }
  return `${lines.join("\n")}\n`;
}

function commandToClaude(pattern) {
  const joined = pattern.map(String).join(" ");
  return `Bash(${joined}:*)`;
}

// Claude accepts home-relative permission anchors (`~/path`) directly. Keep them home-relative in
// generated source artifacts so package-mode doctor is not tied to the machine that packed the npm
// tarball. Absolute paths still render with Claude's `//absolute/path` spelling.
function scopedToolToClaude(tool, scopePath) {
  if (scopePath === "~" || scopePath.startsWith("~/")) return `${tool}(${scopePath})`;
  const abs = scopePath.replace(/^\/+/, "");
  return `${tool}(//${abs})`;
}

// Claude has a real 3-state permissions model (allow/deny/ask), so every resolved behavior and
// arbitrary command maps directly to its native permission bucket.
//
// Under an agent identity, a behavior whose ask a hook decides (`askDecidedByHook`, the
// protected-branch hook for `git push`) keeps its non-identity bucket here: that hook already
// approves the pushes it verifies, so Claude gains no allow rule and the hook still decides the rest.
export function claudePermissions(manifest, overrides = {}, { home: _home = os.homedir(), agentIdentityProviders = [], provider = null } = {}) {
  const identityBehaviors = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders, provider });
  const defaultBehaviors = resolveBehaviors(manifest, overrides.behaviors, { provider });
  const behaviors = identityBehaviors.map((b, i) => (b.askDecidedByHook ? defaultBehaviors[i] : b));
  const arbitraryCommands = resolveArbitraryCommands(manifest, overrides.commands);
  const allow = [...(manifest.tools?.read ?? [])];
  const deny = [];
  const ask = [];

  // A gate behavior gets the final say over its scoped partner: when the gate is not "allow",
  // the scoped rules it governs are dropped entirely rather than rendered, so flipping the gate
  // to deny/ask actually shuts the tool off instead of leaving the scoped allows standing.
  const gateFor = new Map();
  for (const b of behaviors) {
    if (b.kind === "tools-gate" && b.scopedBy) gateFor.set(b.scopedBy, b.bucket);
  }

  for (const b of behaviors) {
    if (b.kind === "tools") {
      if (b.bucket === "allow") allow.push(...(b.tools ?? []));
      continue;
    }
    // The gate itself renders nothing: an unscoped `Write`/`Edit` entry would out-rank every
    // path-scoped rule and defeat the scoping it exists to enable.
    if (b.kind === "tools-gate") continue;
    if (b.kind === "tools-scoped") {
      const gate = gateFor.get(b.id);
      if (gate !== undefined && gate !== "allow") continue;
      const bucket = b.bucket === "deny" ? deny : b.bucket === "ask" ? ask : allow;
      for (const tool of b.tools ?? []) {
        for (const scopePath of b.paths ?? []) bucket.push(scopedToolToClaude(tool, scopePath));
      }
      continue;
    }
    // A repo-scope behavior states an intent no permission rule can express — the boundary is the
    // checkout the session is in, and rule paths are literal. Each provider enforces it in whatever
    // mechanism it has (Claude: a PreToolUse hook; Codex: its workspace sandbox), so the platform
    // renders nothing here and the bucket travels to the provider instead.
    if (b.kind === "repo-scope") continue;
    // Network intent is not a permission rule: go-online is Codex's sandbox switch, and the Claude
    // provider renders its own sandbox key from network-hosts and shell-sandbox.
    if (b.kind === "network" || b.kind === "network-hosts" || b.kind === "shell-sandbox") continue;
    if (b.kind !== "commands") continue;
    // Claude applies an ask rule even when a PreToolUse hook allows the call, so a hook that approves
    // what it can verify (the protected-branch hook for `git push`) needs no ask rule beside it: the
    // hook asks about the rest itself. Allow and deny still render.
    if (b.bucket === "ask" && b.askDecidedByHook) continue;
    const bucket = b.bucket === "deny" ? deny : b.bucket === "ask" ? ask : allow;
    for (const pattern of b.commands ?? []) bucket.push(commandToClaude(pattern));
  }

  for (const [server, tools] of Object.entries(manifest.mcp ?? {})) {
    for (const tool of tools) allow.push(`mcp__${server}__${tool}`);
  }
  for (const c of arbitraryCommands) {
    const bucket = c.bucket === "deny" ? deny : c.bucket === "ask" ? ask : allow;
    bucket.push(commandToClaude(c.tokens));
  }

  return {
    allow: [...new Set(allow)],
    deny: [...new Set(deny)],
    ask: [...new Set(ask)],
  };
}

// Every rule claudePermissions could render from this manifest, in any bucket, whatever the
// behavior's current setting. A rule in a live settings file that is in this set but not in the
// current render is one RoboRepo wrote and has since dropped (a stale install); a rule outside it is
// the user's own. Gates, hook-decided asks, and bucket choices are ignored on purpose: they decide
// where a rule lands, not whether RoboRepo owns it.
export function claudeManagedRules(manifest, overrides = {}) {
  const rules = new Set(manifest.tools?.read ?? []);
  for (const b of resolveBehaviors(manifest, overrides.behaviors)) {
    if (b.kind === "tools") for (const tool of b.tools ?? []) rules.add(tool);
    if (b.kind === "tools-scoped") {
      for (const tool of b.tools ?? []) for (const scopePath of b.paths ?? []) rules.add(scopedToolToClaude(tool, scopePath));
    }
    if (b.kind === "commands") for (const pattern of b.commands ?? []) rules.add(commandToClaude(pattern));
  }
  for (const [server, tools] of Object.entries(manifest.mcp ?? {})) {
    for (const tool of tools) rules.add(`mcp__${server}__${tool}`);
  }
  for (const c of resolveArbitraryCommands(manifest, overrides.commands)) rules.add(commandToClaude(c.tokens));
  return rules;
}

// Merge generated permissions into existing Claude settings, preserving every other key except
// `model`. Global roborepo settings must not pin Claude's model; leave that to the harness/user.
export function renderClaudeSettings(current, manifest, overrides = {}, options = {}) {
  const settings = current.trim() ? JSON.parse(current) : {};
  delete settings.model;
  settings.permissions = claudePermissions(manifest, overrides, options);
  return `${JSON.stringify(settings, null, 2)}\n`;
}
