// OpenCode's permission render: the resolved agent-permission rows (manifests/inventory/
// agent-permissions.json, after the person's overrides and the safeguard floor) as two lists in
// opencode.json.
//
//   permissions  ordered { action, resource, effect } rules, effect allow | ask | deny. OpenCode
//                applies the LAST rule that matches, so broad rules come first. A later config layer
//                can add rules after these, which is why hard denies are not rendered here.
//   policies     { action: "tool.use", resource: "<action>:<resource>", effect: "deny" }. OpenCode
//                applies the EARLIEST-loaded policy document, so a global policy beats any project
//                one, and a tool.use deny ends a call before any plugin runs.
//
// Resources are OpenCode globs: `*` matches any characters, `/` included, and a pattern ending in
// " *" also matches the command with nothing after it ("git push *" matches `git push`). OpenCode
// expands `~/` only in `permissions` rules for read, edit, and external_directory, never in
// policies, so home-anchored paths render as `*/<rest>`, which matches the same folder under any
// home (and the same name elsewhere, which only widens a deny).

import { resolveBehaviors, resolveArbitraryCommands, temporaryLocationPaths } from "../permissions-render.mjs";

// The command rows whose `ask` the RoboRepo plugin answers itself (allow or deny), so no static ask
// survives an unattended `opencode run --auto`, by the plugin's name for each. They render as plain
// asks, which hold if the plugin fails to load.
const PLUGIN_ANSWERED_ROWS = Object.freeze({ push: "push-code", github: "post-to-github", delete: "delete-files" });

// Certificate-authority bundles the *.pem pattern would hide from agent shells, beside the inventory's
// readableExceptions. Without them pip, and Homebrew programs on either kind of Mac, reach no server.
const PUBLIC_CERTIFICATES = Object.freeze([
  "*/cacert.pem",
  ...["/opt/homebrew", "/usr/local"].flatMap((prefix) => ["ca-certificates", "openssl@3", "openssl@4"].map((name) => `${prefix}/etc/${name}/cert.pem`)),
]);

const TOOL_ACTIONS = { Read: "read", Write: "edit", Edit: "edit" };

// The rendered { permissions, policies } for resolved rows.
export function opencodePermissionLists(manifest, overrides = {}, { agentIdentityProviders = [], provider = null } = {}) {
  const rows = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders, provider })
    .filter((row) => !row.claudeOnly && !row.codexOnly);
  const bucketOf = (id) => rows.find((row) => row.id === id)?.bucket;
  const permissions = [];
  const policies = [];
  const deny = (action, resource) => policies.push({ action: "tool.use", resource: `${action}:${resource}`, effect: "deny" });
  const rule = (action, resource, effect) => {
    // A deny the boundary renders stays a rule, so the temporary-location allows after it apply.
    if (effect === "deny") deny(action, resource);
    else permissions.push({ action, resource, effect });
  };

  // 1. File-tool gates: off means the whole tool, ahead of any scoped rule.
  const gates = new Map();
  for (const row of rows.filter((r) => r.kind === "tools-gate")) {
    for (const action of actionsFor(row.tools)) {
      gates.set(action, row.bucket);
      if (row.bucket !== "allow") rule(action, "*", row.bucket);
    }
  }
  const gateOpen = (action) => (gates.get(action) ?? "allow") === "allow";

  // 2. Outside the repo: OpenCode's own external_directory rule, in the boundary's bucket. A
  //    person's deny stays a rule rather than a policy, so the temporary locations below stay
  //    reachable.
  const boundary = bucketOf("repo-write-boundary") ?? "ask";
  permissions.push({ action: "external_directory", resource: "*", effect: boundary });

  // 3. Temporary locations: reachable outside the repo when both scopes and both gates allow.
  const temporary = temporaryLocationPaths(manifest, "opencode");
  const readScope = bucketOf("read-scope") ?? "allow";
  const writeScope = bucketOf("write-scope") ?? "allow";
  if (readScope === "allow" && writeScope === "allow" && gateOpen("read") && gateOpen("edit")) {
    for (const folder of temporary) permissions.push({ action: "external_directory", resource: `${folder}/*`, effect: "allow" });
  }
  for (const [scope, action] of [[readScope, "read"], [writeScope, "edit"]]) {
    if (scope === "allow" || !gateOpen(action)) continue;
    for (const folder of temporary) for (const resource of pathResources(`${folder}/**`)) rule(action, resource, scope);
  }

  // 4. Path-scoped rows with their own paths (read-secrets, edit-plans-store).
  for (const row of rows.filter((r) => r.kind === "tools-scoped" && r.pathsFrom !== "temporaryLocations")) {
    if (row.bucket === "allow") continue;
    for (const action of actionsFor(row.tools)) {
      for (const scopePath of row.paths ?? []) for (const resource of pathResources(scopePath)) rule(action, resource, row.bucket);
    }
  }
  for (const row of rows.filter((r) => r.kind === "tools" && r.bucket !== "allow")) {
    for (const action of actionsFor(row.tools)) rule(action, "*", row.bucket);
  }

  // 5. Shell commands.
  for (const { tokens, bucket } of commandRules(rows, manifest, overrides)) rule("shell", `${tokens.join(" ")} *`, bucket);

  for (const [server, tools] of Object.entries(manifest.mcp ?? {})) {
    for (const tool of tools) permissions.push({ action: `${server}_${tool}`, resource: "*", effect: "allow" });
  }

  return { permissions: unique(permissions), policies: unique(policies) };
}

// Every command prefix with its bucket, broad ones before longer ones, since the last match wins.
function commandRules(rows, manifest, overrides) {
  return [
    ...rows.filter((row) => row.kind === "commands").flatMap((row) => (row.commands ?? []).map((tokens) => ({ tokens: tokens.map(String), bucket: row.bucket }))),
    ...resolveArbitraryCommands(manifest, overrides.commands).map(({ tokens, bucket }) => ({ tokens: tokens.map(String), bucket })),
  ].sort((a, b) => a.tokens.length - b.tokens.length);
}

// The settings the plugin reads beside the lists, from the same resolved rows.
export function opencodePluginOptions(manifest, overrides = {}, { agentIdentityProviders = [], provider = null } = {}) {
  const rows = resolveBehaviors(manifest, overrides.behaviors, { agentIdentityProviders, provider });
  const rowOf = (id) => rows.find((row) => row.id === id);
  const denied = rows.filter((row) => row.kind === "tools-scoped" && row.bucket === "deny" && row.pathsFrom !== "temporaryLocations");
  const secretRows = denied.filter((row) => actionsFor(row.tools).includes("read"));
  return {
    repoWriteBoundary: rowOf("repo-write-boundary")?.bucket ?? "ask",
    temporaryLocations: temporaryLocationPaths(manifest, "opencode"),
    secretFolders: [...new Set(secretRows.flatMap((row) => row.paths ?? []).flatMap((scopePath) => /^(~\/.+)\/\*\*$/.exec(scopePath)?.[1] ?? []))],
    publicFiles: secretRows.length ? [...new Set([...secretRows.flatMap((row) => row.readableExceptions ?? []), ...PUBLIC_CERTIFICATES])] : [],
    guardedCommands: Object.fromEntries(Object.entries(PLUGIN_ANSWERED_ROWS).map(([name, id]) => [name, rowOf(id)?.bucket === "ask" ? rowOf(id).commands : []])),
    deniedCommands: commandRules(rows.filter((row) => !row.claudeOnly && !row.codexOnly), manifest, overrides).filter(({ bucket }) => bucket === "deny").map(({ tokens }) => tokens),
    deniedFiles: Object.fromEntries(["read", "edit"].map((action) => [action, [...new Set(denied
      .filter((row) => actionsFor(row.tools).includes(action))
      .flatMap((row) => row.paths ?? [])
      .flatMap(pathResources))]])),
  };
}

function actionsFor(tools = []) {
  return [...new Set(tools.map((tool) => TOOL_ACTIONS[tool]).filter(Boolean))];
}

// A manifest path pattern as OpenCode resources. `**` becomes `*`, which already spans folders. A
// pattern that can match anywhere (`~/x`, or Claude's `//**/x` anchor) renders twice, as `x` and
// `*/x`: OpenCode names a file inside the session's folder relative to it, so a repo's top-level .env
// is just `.env`.
export function pathResources(scopePath) {
  const collapse = (text) => text.replace(/\*\*/g, "*").replace(/\*(\/\*)+/g, "*");
  const anywhere = /^(?:~\/|\/\/\*\*\/)(.+)$/.exec(scopePath);
  if (!anywhere) return [collapse(scopePath.replace(/^\/\//, "/"))];
  const rest = collapse(anywhere[1]);
  return rest.startsWith("*") ? [rest] : [rest, `*/${rest}`];
}

function unique(rules) {
  const seen = new Set();
  return rules.filter((entry) => {
    const key = JSON.stringify(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
