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

// Rows whose `ask` the RoboRepo plugin answers itself (allow or deny), so no static ask survives an
// unattended `opencode run --auto`. Listed here for the per-harness note, not to change the render:
// they render as plain asks, which hold if the plugin fails to load.
export const PLUGIN_ANSWERED_ROWS = Object.freeze(["push-code", "post-to-github", "delete-files", "repo-write-boundary"]);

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
    for (const folder of temporary) rule(action, pathResource(`${folder}/**`), scope);
  }

  // 4. Path-scoped rows with their own paths (read-secrets, edit-plans-store).
  for (const row of rows.filter((r) => r.kind === "tools-scoped" && r.pathsFrom !== "temporaryLocations")) {
    if (row.bucket === "allow") continue;
    for (const action of actionsFor(row.tools)) {
      for (const scopePath of row.paths ?? []) rule(action, pathResource(scopePath), row.bucket);
    }
  }
  for (const row of rows.filter((r) => r.kind === "tools" && r.bucket !== "allow")) {
    for (const action of actionsFor(row.tools)) rule(action, "*", row.bucket);
  }

  // 5. Shell commands, broad patterns before longer ones, since the last match wins.
  const commands = [];
  for (const row of rows.filter((r) => r.kind === "commands")) {
    for (const pattern of row.commands ?? []) commands.push({ tokens: pattern.map(String), bucket: row.bucket });
  }
  for (const command of resolveArbitraryCommands(manifest, overrides.commands)) commands.push({ tokens: command.tokens.map(String), bucket: command.bucket });
  commands.sort((a, b) => a.tokens.length - b.tokens.length);
  for (const { tokens, bucket } of commands) rule("shell", `${tokens.join(" ")} *`, bucket);

  for (const [server, tools] of Object.entries(manifest.mcp ?? {})) {
    for (const tool of tools) permissions.push({ action: `${server}_${tool}`, resource: "*", effect: "allow" });
  }

  return { permissions: unique(permissions), policies: unique(policies) };
}

// Writes the lists into the config text. Text RoboRepo cannot rewrite faithfully is returned as it
// is, after `warn`.
export function renderOpencodePermissions(current, lists, { readConfig, warn = (message) => console.error(message), refusalMessage }) {
  const { value, refusal } = readConfig(current);
  if (refusal) {
    warn(refusalMessage(refusal));
    return current;
  }
  return `${JSON.stringify({ ...value, permissions: lists.permissions, policies: lists.policies }, null, 2)}\n`;
}

function actionsFor(tools = []) {
  return [...new Set(tools.map((tool) => TOOL_ACTIONS[tool]).filter(Boolean))];
}

// A manifest path pattern as an OpenCode resource: `~/` and Claude's `//` absolute anchor become a
// leading `*/` or `/`, and `**` becomes `*`, which already spans folders.
export function pathResource(scopePath) {
  let resource = scopePath;
  if (resource === "~" || resource.startsWith("~/")) resource = `*/${resource.slice(2)}`;
  else if (resource.startsWith("//")) resource = `/${resource.slice(2)}`;
  resource = resource.replace(/\*\*/g, "*").replace(/\*(\/\*)+/g, "*");
  if (resource.startsWith("/*/")) resource = resource.slice(1);
  return resource;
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
