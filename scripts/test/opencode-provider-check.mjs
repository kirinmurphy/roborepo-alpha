#!/usr/bin/env node
// The OpenCode provider without a running OpenCode: the permissions and policies render (floor
// held with the plugin absent, the identity on or off, a person's denies), the rendered config
// against OpenCode's vendored config schema, the strict-JSON root config merge, the agentShellEnv
// key path and its GIT_CONFIG_COUNT recount, MCP servers, the command check, the 2.x version gate,
// the service-environment switches and doctor's findings against a stub `opencode`, and the token
// reader over a SQLite fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-opencode-provider-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.HOME = tmp;
process.env.ROBOREPO_STATE_ROOT = path.join(tmp, ".roborepo");

const { getHarnessProvider } = await import("../harnesses/registry.mjs");
const { detectHarnessProvider, meetsMinimumVersion } = await import("../harnesses/discovery.mjs");
const { opencodePermissionLists, pathResources } = await import("../harnesses/opencode/permissions.mjs");
const { mergeOpencodeConfig, opencodeConfigEdit, ROBOREPO_PLUGIN_PACKAGE } = await import("../harnesses/opencode/config.mjs");
const { parseOpencodeSession, locateOpencodeSession, loadSqlite } = await import("../harnesses/opencode/transcripts.mjs");
const { applyConfigPatches, removeConfigPatches } = await import("../cli/package-config-patches.mjs");
const { validateJsonSchema } = await import("./lib/json-schema-lite.mjs");

const opencode = getHarnessProvider("opencode");
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));
const schema = JSON.parse(fs.readFileSync(path.join(repoRoot, "scripts/test/fixtures/opencode/config.schema.json"), "utf8"));
const quiet = () => {};

// --- permissions and policies ----------------------------------------------------------------

const policyResources = (lists) => new Set(lists.policies.map((p) => p.resource));
const effectOf = (lists, action, resource) => lists.permissions.findLast((rule) => rule.action === action && rule.resource === resource)?.effect;

for (const agentIdentityProviders of [[], ["github"]]) {
  const label = agentIdentityProviders.length ? "identity on" : "identity off";
  const lists = opencodePermissionLists(manifest, {}, { agentIdentityProviders, provider: opencode });
  const policies = policyResources(lists);
  assert.ok(lists.policies.every((p) => p.action === "tool.use" && p.effect === "deny"), `${label}: every policy is a tool.use deny`);
  // Every deny row that applies to OpenCode is a policy no later layer can loosen.
  for (const row of manifest.behaviors.filter((b) => b.bucket === "deny" && !b.claudeOnly && !b.codexOnly && b.id !== "repo-write-boundary")) {
    if (row.id === "read-and-reply-on-github" || row.kind === "commands") {
      for (const pattern of row.commands ?? []) assert.ok(policies.has(`shell:${pattern.join(" ")} *`), `${label}: ${row.id} ${pattern.join(" ")} is a policy`);
    } else {
      const action = row.tools.includes("Read") ? "read" : "edit";
      for (const scopePath of row.paths) for (const resource of pathResources(scopePath)) assert.ok(policies.has(`${action}:${resource}`), `${label}: ${row.id} ${scopePath} is a policy`);
    }
  }
  // The guarded rows and the boundary are asks the plugin answers; none renders allow through the lift.
  for (const resource of ["git push *", "gh pr comment *", "gh issue create *", "rm *", "git rm *"]) {
    assert.equal(effectOf(lists, "shell", resource), "ask", `${label}: ${resource} renders ask`);
  }
  assert.equal(effectOf(lists, "external_directory", "*"), "ask", `${label}: external_directory renders ask`);
  assert.ok(!lists.permissions.some((rule) => rule.effect === "allow" && /^(git push|gh api|gh pr comment)/.test(rule.resource)), `${label}: no identity-lifted allow`);
  // Temporary locations stay reachable outside the repo.
  assert.equal(effectOf(lists, "external_directory", "~/.roborepo/scratch/*"), "allow", `${label}: scratch is reachable`);
  assert.equal(effectOf(lists, "external_directory", "/tmp/*"), "allow", `${label}: /tmp is reachable`);
}
{
  // A person's deny is a policy; repo-write-boundary's is a rule, so the temporary allows after it apply.
  const lists = opencodePermissionLists(manifest, { behaviors: { "pull-code": "deny", "repo-write-boundary": "deny" } }, { provider: opencode });
  assert.ok(policyResources(lists).has("shell:git pull *"), "a person's deny renders as a policy");
  assert.equal(effectOf(lists, "external_directory", "*"), "deny", "a boundary deny renders as a permissions deny");
  assert.ok(!policyResources(lists).has("external_directory:*"), "never as a policy");
  const at = (resource) => lists.permissions.findIndex((rule) => rule.action === "external_directory" && rule.resource === resource);
  assert.ok(at("*") < at("/tmp/*"), "the temporary allows come after the boundary rule, so they win");
  const allowed = opencodePermissionLists(manifest, { behaviors: { "repo-write-boundary": "allow" } }, { provider: opencode });
  assert.equal(effectOf(allowed, "external_directory", "*"), "allow", "a boundary allow renders allow");
}
{
  // Broad command rules come before longer ones, since OpenCode applies the last match.
  const lists = opencodePermissionLists(manifest, { commands: { "git x": { tokens: ["git"], bucket: "ask" } } }, { provider: opencode });
  const index = (resource) => lists.permissions.findIndex((rule) => rule.action === "shell" && rule.resource === resource);
  assert.ok(index("git *") < index("git status *"), "git * precedes git status *");
}
// Matched the way OpenCode 2.4.6 does (`*` spans folders, a trailing " *" is optional), over the names
// it gives files: relative inside the session's folder, absolute outside it.
{
  const matches = (pattern, value) => {
    let source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`;
    return new RegExp(`^${source}$`, "si").test(value);
  };
  const { policies } = opencodePermissionLists(manifest, {}, { provider: opencode });
  const denied = (resource) => policies.some((policy) => matches(policy.resource, resource));
  for (const secret of [".env", ".env.local", ".env.ci.local", "api/.env", "/x/y/.env", "server.pem", "certs/server.pem", "/etc/x.pem", "id_rsa", "keys/id_ed25519", ".ssh/config", "/Users/a/.ssh/id", "/home/a/.aws/credentials"]) {
    assert.ok(denied(`read:${secret}`), `reading ${secret} is denied`);
  }
  for (const plan of ["repo_plans/plans/a.md", "/w/repo_plans/plans/a.md"]) assert.ok(denied(`edit:${plan}`), `editing ${plan} is denied`);
  for (const fine of ["read:src/env.js", "read:.env.example", "read:docs/pem.md", "edit:src/app.js", "shell:git push origin feat"]) assert.ok(!denied(fine), `${fine} is not denied`);
  assert.ok(denied("shell:git push --force") && denied("shell:git push --force origin x"), "a force push is denied with and without arguments");
}

// --- the rendered config validates against OpenCode's schema ----------------------------------

const generated = fs.readFileSync(path.join(repoRoot, "generated/opencode/opencode.json"), "utf8");
assert.deepEqual(validateJsonSchema(schema, JSON.parse(generated)), [], "the tracked baseline is a valid OpenCode 2 config");
for (const agentIdentityProviders of [[], ["github"]]) {
  const rendered = opencode.adapters.permissions.render(generated, manifest, { behaviors: { "pull-code": "deny" } }, "opencode.json", { agentIdentityProviders });
  assert.deepEqual(validateJsonSchema(schema, JSON.parse(rendered)), [], "a live render is a valid OpenCode 2 config");
  const entry = JSON.parse(rendered).plugins.find((p) => p.package === ROBOREPO_PLUGIN_PACKAGE);
  assert.equal(entry.options.repoWriteBoundary, "ask", "the plugin entry carries the boundary bucket");
  assert.ok(entry.options.temporaryLocations.includes("~/.roborepo/scratch"), "and the temporary locations");
}
assert.ok(validateJsonSchema(schema, { permissions: [{ action: "shell", resource: "x", effect: "maybe" }] }).length > 0, "the validator rejects a bad effect");

// --- root config: strict JSON, plugin entry, MCP ----------------------------------------------

{
  const messages = [];
  const commented = '{\n  // mine\n  "model": "x",\n}\n';
  assert.equal(mergeOpencodeConfig(generated, commented, { warn: (m) => messages.push(m) }), commented, "a file with comments is left unchanged");
  assert.match(messages[0], /left opencode\.json unchanged: it has comments, trailing commas/, "with a message saying why");
  assert.match(messages[0], /permissions and safeguards are missing or out of date in OpenCode/, "and that the safeguards are not current until it is fixed");
  const warned = [];
  const renderedFromCommented = (() => {
    const original = console.error;
    console.error = (m) => warned.push(m);
    try {
      return opencode.adapters.permissions.render(commented, manifest, {}, "opencode.json", {});
    } finally {
      console.error = original;
    }
  })();
  assert.equal(renderedFromCommented, commented, "the permission render also leaves it unchanged");
  assert.equal(warned.length, 1, "and says so");

  const local = JSON.stringify({ model: "mine", plugins: ["other-plugin", { package: ROBOREPO_PLUGIN_PACKAGE, options: { env: { GIT_CONFIG_KEY_1: "include.path", GIT_CONFIG_VALUE_1: "/x" } } }], permissions: [{ action: "shell", resource: "*", effect: "allow" }] });
  const merged = JSON.parse(mergeOpencodeConfig(generated, local));
  assert.equal(merged.model, "mine", "the person's own keys win");
  assert.deepEqual(merged.permissions, JSON.parse(local).permissions, "lists RoboRepo already rendered, with the person's settings, survive a baseline merge");
  assert.deepEqual(JSON.parse(mergeOpencodeConfig(generated, '{"model":"mine"}')).permissions, JSON.parse(generated).permissions, "a file RoboRepo has not rendered yet gets the baseline's");

  // A person's own entries survive the first install, a settings change, and a repeated render.
  const mine = { permissions: [{ action: "shell", resource: "make *", effect: "deny" }, { action: "shell", resource: "git push *", effect: "ask" }], policies: [{ action: "tool.use", resource: "shell:*", effect: "allow" }, { action: "mcp.use", resource: "x", effect: "deny" }] };
  const renderWith = (text, behaviors = {}) => opencode.adapters.permissions.render(text, manifest, { behaviors }, "opencode.json", {});
  const ours = opencodePermissionLists(manifest, {}, { provider: opencode });
  let current = mergeOpencodeConfig(generated, JSON.stringify(mine));
  for (const behaviors of [{}, { "pull-code": "deny" }, {}, {}]) {
    current = renderWith(mergeOpencodeConfig(generated, current), behaviors);
    const { permissions, policies } = JSON.parse(current);
    assert.deepEqual(permissions.slice(-2), mine.permissions, "the person's permissions come last, so they win");
    assert.deepEqual(policies.slice(0, 2), mine.policies, "the person's policies come first, so RoboRepo's denies hold");
    assert.equal(policies.at(-1).effect, "deny");
    assert.equal(policies.some((policy) => policy.resource === "shell:git pull *"), behaviors["pull-code"] === "deny", "RoboRepo's own rules follow its settings");
  }
  assert.equal(JSON.parse(current).permissions.length, ours.permissions.length + 2, "nothing is added twice");
  const edited = JSON.parse(current);
  edited.permissions.splice(3, 0, { action: "webfetch", resource: "*", effect: "ask" });
  assert.deepEqual(JSON.parse(renderWith(JSON.stringify(edited))).permissions.slice(-3, -2), [{ action: "webfetch", resource: "*", effect: "ask" }], "a rule added among RoboRepo's is still the person's");

  // With "commit code" at ask, the baseline's allow is not a rule RoboRepo rendered, so the same rule is the person's.
  const asks = { "commit-code": "ask" };
  const commitRules = (text) => JSON.parse(text).permissions.filter((rule) => rule.resource === "git commit *").map((rule) => rule.effect);
  let committed = renderWith(mergeOpencodeConfig(generated, JSON.stringify({ model: "mine" })), asks);
  const withOwn = JSON.parse(committed);
  withOwn.permissions.push({ action: "shell", resource: "git commit *", effect: "allow" });
  committed = JSON.stringify(withOwn);
  for (let update = 0; update < 3; update += 1) {
    committed = mergeOpencodeConfig(generated, committed);
    assert.deepEqual(commitRules(committed), ["ask", "allow"], "a merge keeps the person's copy of a baseline rule");
    assert.deepEqual(JSON.parse(opencode.adapters.rootConfig.withdraw(committed, { ours: [generated] })).permissions, [{ action: "shell", resource: "git commit *", effect: "allow" }], "and so does an uninstall then");
    committed = renderWith(committed, asks);
    assert.deepEqual(commitRules(committed), ["ask", "allow"], "and so does the render after it");
  }

  assert.equal(merged.plugins[0], "other-plugin", "other plugin entries stay where they were");
  const env = merged.plugins[1].options.env;
  assert.equal(env.GIT_CONFIG_KEY_0, "core.hooksPath", "the baseline's backstop variables join the entry");
  assert.equal(env.GIT_CONFIG_COUNT, "2", "and the count covers both pairs");
}
{
  const spec = { name: "fx", commandOrUrl: "npx", args: ["fx-mcp"] };
  const configPath = path.join(tmp, "mcp-opencode.json");
  fs.writeFileSync(configPath, generated);
  const added = opencode.adapters.mcp.addServer(spec, { configPath });
  assert.equal(added.changed, true);
  fs.writeFileSync(configPath, added.content);
  assert.deepEqual(JSON.parse(added.content).mcp.servers.fx, { type: "local", command: ["npx", "fx-mcp"] }, "a local server renders as mcp.servers.<name>");
  assert.deepEqual(opencode.adapters.mcp.list({ configPath }), ["fx"]);
  const remote = opencode.adapters.mcp.addServer({ name: "web", commandOrUrl: "https://example.invalid/mcp", args: [] }, { configPath });
  assert.deepEqual(JSON.parse(remote.content).mcp.servers.web, { type: "remote", url: "https://example.invalid/mcp" }, "a URL renders as a remote server");
  assert.deepEqual(validateJsonSchema(schema, JSON.parse(remote.content)), [], "MCP servers keep the config valid");
  const removed = opencode.adapters.mcp.removeServer("fx", { configPath });
  assert.equal(JSON.parse(removed.content).mcp, undefined, "removing the last server removes the empty mcp key");
}

// --- agentShellEnv key path and the identity package's patches --------------------------------

{
  const text = JSON.stringify({ plugins: ["other", { package: ROBOREPO_PLUGIN_PACKAGE, options: { env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "~/h" } } }] });
  const set = opencodeConfigEdit.set(text, ["agentShellEnv", "GH_TOKEN"], "");
  assert.equal(JSON.parse(set).plugins[1].options.env.GH_TOKEN, "", "set writes the plugin entry's options.env");
  assert.equal(JSON.parse(set).plugins[0], "other", "other plugin entries are untouched");
  assert.deepEqual(opencodeConfigEdit.get(set, ["agentShellEnv", "GH_TOKEN"]), { found: true, value: "" });
  assert.equal(opencode.adapters.agentShell.envValue(set, "GIT_CONFIG_KEY_0"), "core.hooksPath", "agentShell reads the same variables");
  const removed = opencodeConfigEdit.delete(set, ["agentShellEnv", "GH_TOKEN"]);
  assert.equal(JSON.parse(removed).plugins[1].options.env.GH_TOKEN, undefined, "delete removes it");

  const identity = JSON.parse(fs.readFileSync(path.join(repoRoot, "globals/packages/github-agent-identity/package.config.json"), "utf8"));
  const component = identity.resources.find((r) => r.type === "config-patch" && r.harness === "opencode");
  const configPath = path.join(tmp, "identity-opencode.json");
  fs.writeFileSync(configPath, generated);
  const options = { configPath, write: (t) => fs.writeFileSync(configPath, t), log: quiet };
  applyConfigPatches({ id: "github-agent-identity", components: [] }, component, options);
  let env = JSON.parse(fs.readFileSync(configPath, "utf8")).plugins[0].options.env;
  assert.equal(env.GIT_CONFIG_KEY_1, "include.path", "the identity package reaches agent shells");
  assert.equal(env.GH_TOKEN, "", "with the person's token cleared");
  assert.equal(env.GIT_CONFIG_COUNT, "2", "and the recount covers its pair");
  removeConfigPatches({ id: "github-agent-identity", components: [] }, component, options);
  env = JSON.parse(fs.readFileSync(configPath, "utf8")).plugins[0].options.env;
  assert.equal(env.GIT_CONFIG_KEY_1, undefined, "disabling removes it");
  assert.equal(env.GIT_CONFIG_COUNT, "1", "and the count follows");
}

// --- commands ---------------------------------------------------------------------------------

assert.throws(() => opencode.adapters.commands.validate("---\ndescription: x\n---\n\nRun !`git push` now\n"), /bypassing its permissions/, "a command with !`...` is refused");
assert.doesNotThrow(() => opencode.adapters.commands.validate("Use `git push` with $ARGUMENTS"), "ordinary backticks are fine");

// OpenCode hands its prompt hook the expanded command file, without its frontmatter and with the
// arguments on the next line; the title adapter turns that back into what the person typed.
for (const file of fs.readdirSync(path.join(repoRoot, "generated/packages/plan-suite/opencode/commands"))) {
  const name = `/${path.basename(file, ".md")}`;
  const body = fs.readFileSync(path.join(repoRoot, "generated/packages/plan-suite/opencode/commands", file), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  const promptOf = (prompt) => opencode.adapters.sessionTitle.readHookInput(JSON.stringify({ prompt })).prompt;
  assert.equal(promptOf(`${body}\nmy plan\nsecond line`), `${name} my plan\nsecond line`, `${name} with arguments`);
  assert.equal(promptOf(body), name, `${name} alone`);
  assert.equal(promptOf("fix the bug"), "fix the bug", "an ordinary prompt is unchanged");
}

// --- version gate -----------------------------------------------------------------------------

assert.equal(meetsMinimumVersion("opencode v2.4.6", "2.0.0"), true);
assert.equal(meetsMinimumVersion("1.19.6", "2.0.0"), false);
assert.equal(meetsMinimumVersion("no version here", "2.0.0"), false);
{
  const bin = path.join(tmp, "bin-v1");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "opencode"), "#!/bin/sh\necho 1.19.6\n", { mode: 0o755 });
  fs.mkdirSync(path.join(tmp, ".config", "opencode"), { recursive: true });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
  try {
    const detected = detectHarnessProvider(opencode.manifest);
    assert.ok(!detected.evidence.some((item) => item.kind === "executable"), "OpenCode 1.x is not counted");
    assert.equal(detected.status, "absent", "so OpenCode 1.x is not managed");
    assert.ok(detected.warnings.some((w) => /supports 2\.0\.0 and later/.test(w)), "and discovery says why");
    fs.writeFileSync(path.join(bin, "opencode"), "#!/bin/sh\necho opencode v2.4.6\n", { mode: 0o755 });
    assert.equal(detectHarnessProvider(opencode.manifest).status, "detected", "OpenCode 2 is detected");
  } finally {
    process.env.PATH = originalPath;
  }
}

// --- service environment and doctor, against a stub opencode ----------------------------------

{
  const bin = path.join(tmp, "bin-stub");
  const log = path.join(tmp, "opencode-calls.log");
  const state = path.join(tmp, "service-env.json");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(state, "{}");
  fs.writeFileSync(path.join(bin, "opencode"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
const env = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, "utf8"));
if (args[0] === "service" && args[1] === "set") { env[args[3]] = args[4]; fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(env)); }
if (args[0] === "service" && args[1] === "unset") { delete env[args[3]]; fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(env)); }
if (args[0] === "service" && args[1] === "get") process.stdout.write(env[args[3]] ?? "");
if (args[0] === "plugin" && args[1] === "list") process.stdout.write(process.env.STUB_PLUGINS ?? "");
`, { mode: 0o755 });
  const executable = path.join(bin, "opencode");
  const calls = () => fs.readFileSync(log, "utf8");

  // A switch the person set themselves stays after uninstall, and a value RoboRepo replaced comes back.
  const ownSwitch = path.join(tmp, "own-switches.json");
  fs.writeFileSync(state, JSON.stringify({ OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "0" }));
  opencode.adapters.hostService.install({ executable, record: ownSwitch });
  opencode.adapters.hostService.install({ executable, record: ownSwitch });
  assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).OPENCODE_CONFIG_PROJECT_DISABLE, "1");
  opencode.adapters.hostService.remove({ executable, record: ownSwitch });
  assert.deepEqual(JSON.parse(fs.readFileSync(state, "utf8")), { OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "0" }, "uninstall leaves the service as the person had it");

  // A switch the person changed after install keeps their value, with or without a record.
  const laterSwitch = path.join(tmp, "later-switches.json");
  for (const record of [laterSwitch, null]) {
    fs.writeFileSync(state, "{}");
    opencode.adapters.hostService.install({ executable, record });
    fs.writeFileSync(state, JSON.stringify({ OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "2" }));
    const lines = opencode.adapters.hostService.remove({ executable, record: record ?? path.join(tmp, "no-such-record.json") });
    assert.deepEqual(JSON.parse(fs.readFileSync(state, "utf8")), { OPENCODE_CONFIG_PROJECT_DISABLE: "2" }, `uninstall keeps a switch changed since install (${record ? "recorded" : "no record"})`);
    assert.ok(lines.some((line) => /changed since install; kept/.test(line)), "and says so");
  }
  fs.writeFileSync(state, "{}");

  const installed = opencode.adapters.hostService.install({ executable });
  assert.match(calls(), /service set env OPENCODE_CONFIG_PROJECT_DISABLE 1/, "update sets the project-config switch");
  assert.match(calls(), /service set env OPENCODE_DISABLE_CLAUDE_CODE 1/, "and the Claude-fallback switch");
  assert.ok(installed.every((line) => /^set: /.test(line)), "reporting each");
  assert.ok(opencode.adapters.hostService.install({ executable }).every((line) => /^ok: /.test(line)), "a second update changes nothing");

  const home = path.join(tmp, ".config", "opencode");
  const paths = {
    plugin: path.join(home, "roborepo", "plugin"),
    safeguards: path.join(home, "roborepo", "safeguards"),
    rootConfig: path.join(home, "opencode.json"),
    status: path.join(home, "roborepo", "status.json"),
    alternateConfig: path.join(home, "opencode.jsonc"),
  };
  fs.mkdirSync(paths.plugin, { recursive: true });
  fs.mkdirSync(paths.safeguards, { recursive: true });
  fs.writeFileSync(paths.rootConfig, generated);
  const failures = () => opencode.adapters.hostService.check({ executable, paths, retryDelayMs: 0 }).filter((f) => f.level === "fail").map((f) => f.message);
  process.env.STUB_PLUGINS = "roborepo  ./roborepo/plugin\n";
  assert.deepEqual(failures(), [], "a complete install passes");
  process.env.STUB_PLUGINS = "other\n";
  assert.match(failures().join("\n"), /lists no roborepo plugin/, "a configured plugin OpenCode did not load fails");
  process.env.STUB_PLUGINS = "roborepo\n";
  fs.rmSync(paths.plugin, { recursive: true });
  assert.match(failures().join("\n"), /plugin folder .* is missing/, "a missing plugin folder fails");
  fs.mkdirSync(paths.plugin, { recursive: true });
  fs.writeFileSync(paths.rootConfig, "{}");
  assert.match(failures().join("\n"), /does not list the RoboRepo plugin/, "a missing plugin entry fails");
  fs.writeFileSync(paths.rootConfig, generated);
  const healthy = { node: "/usr/bin/node", hooks: ["permission.evaluate", "shell.create.before", "tool.execute.before"] };
  fs.writeFileSync(paths.status, JSON.stringify({ ...healthy, node: null }));
  assert.match(failures().join("\n"), /found no node/, "a plugin without Node fails");
  fs.writeFileSync(paths.status, JSON.stringify({ ...healthy, hooks: ["session.prompt"] }));
  assert.match(failures().join("\n"), /does not offer the permission\.evaluate/, "a release without the permission hook fails");
  fs.writeFileSync(paths.status, JSON.stringify({ ...healthy, instructionsApi: false }));
  assert.deepEqual(failures(), []);
  assert.ok(opencode.adapters.hostService.check({ executable, paths, retryDelayMs: 0 }).some((f) => f.level === "warn" && /no session instructions API/.test(f.message)), "a missing instructions API is a warning");
  fs.writeFileSync(paths.status, JSON.stringify({ ...healthy, secretFiles: "names" }));
  assert.ok(opencode.adapters.hostService.check({ executable, paths, retryDelayMs: 0 }).some((f) => f.level === "warn" && /could not hide secret files/.test(f.message)), "shells that can read secret files are a warning");
  fs.writeFileSync(paths.alternateConfig, "{}");
  assert.ok(opencode.adapters.hostService.check({ executable, paths, retryDelayMs: 0 }).some((f) => f.level === "warn" && /opencode\.jsonc also exists/.test(f.message)), "an opencode.jsonc beside opencode.json is a warning");
  assert.ok(opencode.adapters.hostService.install({ executable, alternateConfig: paths.alternateConfig })[0].startsWith("warn: "), "update warns about it too");

  const sidecar = path.join(home, "roborepo", "hooks.json");
  fs.writeFileSync(sidecar, "{}");
  fs.mkdirSync(path.join(home, "roborepo", "shells", "abc"), { recursive: true });
  fs.writeFileSync(path.join(home, "roborepo", "shells", "abc", "zsh"), "");
  assert.ok(opencode.adapters.hostService.remove({ executable, dryRun: true }).every((line) => /^would /.test(line)), "a dry run only says what it would do");
  assert.ok(fs.existsSync(sidecar), "and removes nothing");
  fs.rmSync(paths.plugin, { recursive: true });
  fs.rmSync(paths.safeguards, { recursive: true });
  const removed = opencode.adapters.hostService.remove({ executable });
  assert.equal(fs.existsSync(path.join(home, "roborepo")), false, "uninstall leaves no roborepo folder once its files are gone");
  assert.match(calls(), /service unset env OPENCODE_CONFIG_PROJECT_DISABLE/, "uninstall unsets the project-config switch");
  assert.match(calls(), /service unset env OPENCODE_DISABLE_CLAUDE_CODE/, "and the Claude-fallback switch");
  assert.ok(removed.every((line) => /^(unset|remove): /.test(line)));
  assert.match(failures().join("\n"), /OPENCODE_CONFIG_PROJECT_DISABLE is unset/, "doctor fails a missing switch");
  assert.ok(opencode.adapters.hostService.install({ executable: null, alternateConfig: null })[0].startsWith("skip: "), "no executable is a skip, not an error");
}

// --- token and cost data from opencode.db ----------------------------------------------------

const sqlite = loadSqlite();
if (!sqlite) {
  console.log("skip: node:sqlite is unavailable in this Node; the OpenCode token reader reports transcripts as unavailable here");
} else {
  const dbPath = path.join(tmp, "opencode.db");
  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, title text, model text, cost real DEFAULT 0 NOT NULL,
    tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL, tokens_reasoning integer DEFAULT 0 NOT NULL,
    tokens_cache_read integer DEFAULT 0 NOT NULL, tokens_cache_write integer DEFAULT 0 NOT NULL);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);
    CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, data text NOT NULL);`);
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("ses_1", "Fix the thing", JSON.stringify({ id: "big-pickle", providerID: "opencode" }), 0.25, 1000, 200, 50, 300, 40);
  // As OpenCode 2 stores them: one assistant message per model call with its tokens and empty
  // content, and its tool calls as session_part rows.
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?)").run("m1", "ses_1", "assistant", JSON.stringify({ tokens: { input: 900, output: 120, reasoning: 20, cache: { read: 100, write: 40 } }, content: [] }));
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?)").run("m2", "ses_1", "assistant", JSON.stringify({ tokens: { input: 100, output: 80, reasoning: 0, cache: { read: 1200, write: 0 } }, content: [] }));
  // A call still running: OpenCode has written the message, with its tokens still zero.
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?)").run("m4", "ses_1", "assistant", JSON.stringify({ tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, content: [] }));
  for (const [ordinal, type, data] of [[0, "reasoning", { type: "reasoning", text: "x" }], [1, "tool", { type: "tool", name: "shell" }], [2, "tool", { type: "tool", name: "docs_find" }], [3, "text", { type: "text", text: "x" }]]) {
    db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?)").run("m1", "ses_1", ordinal, type, JSON.stringify(data));
  }
  db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?)").run("mx", "ses_other", 0, "tool", JSON.stringify({ type: "tool", name: "read" }));
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?)").run("m3", "ses_1", "user", JSON.stringify({ text: "hi" }));
  db.close();
  assert.equal(locateOpencodeSession("ses_1", { dbPath }), dbPath, "locate finds the session's database");
  assert.equal(locateOpencodeSession("ses_missing", { dbPath }), null);
  const { stats } = parseOpencodeSession(dbPath, { sessionId: "ses_1", mcpServers: ["docs"] });
  assert.deepEqual(stats.tokens, { input: 1000, output: 250, cache_creation: 40, cache_read: 300, total: 1590 }, "tokens come from session_v2, reasoning counted as output");
  assert.equal(stats.model, "opencode/big-pickle");
  assert.equal(stats.details.cost_usd, 0.25, "with the session's cost");
  assert.equal(stats.assistant_turns, 3);
  assert.equal(stats.max_output_tokens, 120);
  assert.equal(stats.model_calls, 2, "one model call per assistant message that reports input, not one still running");
  assert.equal(stats.context_tokens, 1300, "the latest reported call's input, cache reads, and cache writes");
  assert.deepEqual(stats.tools, { Bash: 1, mcp__docs__find: 1 }, "tools are counted under the names captures use");
  assert.deepEqual([stats.mcp_calls, stats.mcp_servers], [1, { docs: 1 }], "and MCP calls by server");

  // OpenCode can leave the session's model null for its whole life; each assistant message still names its own.
  let modelDatabases = 0;
  const modelIn = (sessionModel, messageModels) => {
    const file = path.join(tmp, `models-${modelDatabases++}.db`);
    fs.copyFileSync(dbPath, file);
    const m = new sqlite.DatabaseSync(file);
    m.prepare("UPDATE session_v2 SET model = ?").run(sessionModel && JSON.stringify(sessionModel));
    for (const [id, model] of Object.entries(messageModels)) m.prepare("UPDATE session_message SET data = json_set(data, '$.model', json(?)) WHERE id = ?").run(JSON.stringify(model), id);
    m.close();
    return parseOpencodeSession(file, { sessionId: "ses_1" }).stats.model;
  };
  const opus = { id: "opus", providerID: "claude-agent" };
  const pickle = { id: "big-pickle", providerID: "opencode", variant: "default" };
  assert.equal(modelIn(null, {}), null, "a session that names no model anywhere stays unknown");
  assert.equal(modelIn(null, { m1: opus }), "claude-agent/opus", "a session with no model takes its messages' model");
  assert.equal(modelIn(null, { m1: opus, m2: pickle }), "opencode/big-pickle", "the latest message that names one wins");
  assert.equal(modelIn(opus, { m2: pickle }), "claude-agent/opus", "a model on the session itself comes first");

  // Skill loads: the agent's completed skill calls, a person's picks kept in their own message, and a
  // load through OpenCode's API. Each record keeps the skill's id, which its display name can differ from.
  assert.deepEqual(stats.skills_loaded, [], "a session with no load has an empty list");
  let skillDatabases = 0;
  const skillsIn = (messages, parts = []) => {
    const file = path.join(tmp, `skills-${skillDatabases++}.db`);
    const s = new sqlite.DatabaseSync(file);
    s.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, model text, cost real, tokens_input integer, tokens_output integer,
      tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer);
      CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);
      CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, data text NOT NULL);
      INSERT INTO session_v2 VALUES ('ses_1', null, 0, 1, 1, 0, 0, 0);`);
    for (const [id, type, data] of messages) s.prepare("INSERT INTO session_message VALUES (?, 'ses_1', ?, ?)").run(id, type, JSON.stringify(data));
    parts.forEach(([messageId, data], ordinal) => s.prepare("INSERT INTO session_part VALUES (?, 'ses_1', ?, 'tool', ?)").run(messageId, ordinal, JSON.stringify(data)));
    s.close();
    return parseOpencodeSession(file, { sessionId: "ses_1" }).stats.skills_loaded;
  };
  const skillPart = (status, input) => ({ type: "tool", name: "skill", state: { status, input } });
  assert.deepEqual(skillsIn([
    ["u1", "user", { text: "go", skills: [{ id: "picked", name: "Picked Skill" }] }],
    ["a1", "assistant", { content: [] }],
    ["k1", "skill", { skill: "by-api", name: "By API", text: "x" }],
  ], [
    ["a1", skillPart("completed", { id: "by-agent" })],
    ["a1", skillPart("completed", { id: "by-agent" })],
    ["a1", skillPart("running", {})],
    ["a1", skillPart("error", { id: "refused" })],
  ]), ["picked", "by-agent", "by-api"], "each completed load once, by id, in the order of the conversation");
  assert.equal(skillsIn([["a1", "assistant", {}]], [["a1", skillPart("completed", { name: "no-id" })]]), null, "a skill call without an id is an unknown format");
  assert.equal(skillsIn([["u1", "user", { skills: [{ name: "no-id" }] }]]), null, "so is a picked skill without one");
  assert.equal(skillsIn([["k1", "skill", { name: "no-id" }]]), null, "and a skill message without one");
  assert.deepEqual(skillsIn([], [["missing", skillPart("completed", { id: "by-agent" })]]), ["by-agent"], "a call whose message is gone still counts");
  assert.equal(skillsIn([["u1", "user", 5]]), null, "a message that is no record is an unknown format");

  // A session_part table that cannot be read may hold a skill; the session's tokens are still known.
  const changed = path.join(tmp, "changed.db");
  const c = new sqlite.DatabaseSync(changed);
  c.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, model text, cost real, tokens_input integer, tokens_output integer,
    tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);
    CREATE TABLE session_part (renamed_id text NOT NULL, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);
    INSERT INTO session_v2 VALUES ('ses_1', null, 0, 1, 1, 0, 0, 0);`);
  for (const part of [{ type: "tool", name: "shell" }, skillPart("completed", { id: "by-agent" })]) c.prepare("INSERT INTO session_part VALUES ('a1', 'ses_1', 'tool', ?)").run(JSON.stringify(part));
  const renamed = parseOpencodeSession(changed, { sessionId: "ses_1" }).stats;
  assert.deepEqual([renamed.tool_calls, renamed.skills_loaded], [2, ["by-agent"]], "calls count without the column that names their message");
  c.exec("ALTER TABLE session_message RENAME COLUMN id TO renamed_id");
  c.prepare("INSERT INTO session_message VALUES ('a1', 'ses_1', 'assistant', ?)").run(JSON.stringify({ tokens: { input: 3 } }));
  const renamedMessages = parseOpencodeSession(changed, { sessionId: "ses_1" }).stats;
  assert.deepEqual([renamedMessages.tokens.total, renamedMessages.model_calls, renamedMessages.tool_calls, renamedMessages.skills_loaded], [2, 1, 2, ["by-agent"]]);
  c.exec("ALTER TABLE session_part RENAME COLUMN session_id TO renamed_session");
  c.close();
  const unreadableParts = parseOpencodeSession(changed, { sessionId: "ses_1" }).stats;
  assert.deepEqual([unreadableParts.skills_loaded, unreadableParts.tokens.total], [null, 2]);

  // A database without session_part counts tool parts the messages' content keeps.
  const older = path.join(tmp, "older.db");
  const o = new sqlite.DatabaseSync(older);
  o.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, title text, model text, cost real, tokens_input integer, tokens_output integer,
    tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);`);
  o.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("ses_1", null, null, 0, 1, 1, 0, 0, 0);
  o.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?)").run("m1", "ses_1", "assistant", JSON.stringify({ tokens: { output: 5 }, content: [{ type: "tool", name: "shell" }] }));
  o.close();
  const olderStats = parseOpencodeSession(older, { sessionId: "ses_1" }).stats;
  assert.deepEqual(olderStats.tools, { Bash: 1 }, "an older database counts tools from message content");
  assert.deepEqual([olderStats.model_calls, olderStats.context_tokens], [0, null], "and a message without input tokens is no reported call");

  assert.deepEqual(olderStats.skills_loaded, [], "with no skill call among them");
  for (const data of ["{", "5", '{"content":"damaged"}', '{"content":[5]}', '{"content":[[]]}', '{"content":[{}]}', '{"content":[{"name":"shell"}]}']) {
    const damaged = new sqlite.DatabaseSync(older);
    damaged.prepare("INSERT OR REPLACE INTO session_message VALUES ('m2', 'ses_1', 'assistant', ?)").run(data);
    damaged.close();
    assert.equal(parseOpencodeSession(older, { sessionId: "ses_1" }).stats.skills_loaded, null, `content that cannot be read may hold a load: ${data}`);
  }

  // Without message ids, each message keeps the calls in its own content, so the order still holds.
  const unnamed = path.join(tmp, "unnamed.db");
  const n = new sqlite.DatabaseSync(unnamed);
  n.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, model text, cost real, tokens_input integer, tokens_output integer,
    tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer);
    CREATE TABLE session_message (renamed_id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, data text NOT NULL);
    INSERT INTO session_v2 VALUES ('ses_1', null, 0, 1, 1, 0, 0, 0);`);
  for (const [id, type, data] of [
    ["a1", "assistant", { content: [{ type: "text", text: "x" }, skillPart("completed", { id: "early" })] }],
    ["u1", "user", { skills: [{ id: "picked" }] }],
    ["a2", "assistant", { content: [skillPart("completed", { id: "late" })] }],
  ]) n.prepare("INSERT INTO session_message VALUES (?, 'ses_1', ?, ?)").run(id, type, JSON.stringify(data));
  n.close();
  assert.deepEqual(parseOpencodeSession(unnamed, { sessionId: "ses_1" }).stats.skills_loaded, ["early", "picked", "late"]);

  // A schema without a column the reader needs gives empty stats, never a throw.
  const drifted = path.join(tmp, "drifted.db");
  const d = new sqlite.DatabaseSync(drifted);
  d.exec("CREATE TABLE session_v2 (id text PRIMARY KEY, title text); INSERT INTO session_v2 VALUES ('ses_1', 't');");
  d.close();
  const empty = parseOpencodeSession(drifted, { sessionId: "ses_1" });
  assert.equal(empty.stats.tokens.total, 0, "a missing column gives empty stats");
  assert.equal(empty.stats.skills_loaded, null, "and unknown skill loads");
  assert.equal(parseOpencodeSession(path.join(tmp, "missing.db"), { sessionId: "ses_1" }).stats.tokens.total, 0, "a missing database gives empty stats");

  // A capture hook the plugin runs names no transcript file; capture reads the session's tokens
  // through the provider, from OpenCode's database under its data folder.
  const dataHome = path.join(tmp, "xdg-data");
  fs.mkdirSync(path.join(dataHome, "opencode"), { recursive: true });
  fs.copyFileSync(dbPath, path.join(dataHome, "opencode", "opencode.db"));
  const telemetryDir = path.join(process.env.ROBOREPO_STATE_ROOT, "telemetry");
  fs.mkdirSync(telemetryDir, { recursive: true });
  fs.writeFileSync(path.join(telemetryDir, "state.json"), JSON.stringify({ enabled: true }));
  const { spawnSync } = await import("node:child_process");
  const { claudeToolEvent } = await import("../../globals/harnesses/opencode/plugin/tool-events.mjs");
  const calls = [["edit", { path: "a.js" }], ["patch", { patchText: "x" }], ["read", { path: "b.js" }], ["shell", { command: "npm test" }]];
  for (const [i, [tool, input]] of calls.entries()) {
    const capture = spawnSync(process.execPath, [path.join(repoRoot, "scripts/cli/main.mjs"), "telemetry", "capture", "--harness", "opencode", "--event", "PostToolUse"], {
      input: JSON.stringify(claudeToolEvent({ sessionID: "ses_1", id: `t${i}`, tool, input }, { cwd: tmp })),
      encoding: "utf8",
      env: { ...process.env, XDG_DATA_HOME: dataHome },
    });
    assert.equal(capture.status, 0, `telemetry capture ran: ${capture.stderr}`);
  }
  const records = fs.readFileSync(path.join(telemetryDir, "spool", "opencode.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(records.at(-1).tokens.total, 1590, "an OpenCode capture records the session's tokens");
  assert.equal(records.at(-1).details.cost_usd, 0.25, "and its cost");
  assert.deepEqual(records.at(-1).session.skills_loaded, [], "and its skill loads");
  assert.ok(records.every((record) => typeof record.counter === "string" && record.counter === records[0].counter), "every capture names the session's one running total");
  assert.deepEqual(records.map((record) => record.delta_tokens), [1590, 0, 0, 0], "so the session's tokens count once");
  assert.equal(records[0].tool.file_ext, "js", "an edit records its file type");
  assert.equal(records.at(-1).operation.category, "test", "a test run is recognized");
  assert.equal(records.at(-1).phase.name, "verification", "and gives the phase");
  const activity = fs.readdirSync(path.join(telemetryDir, "collector")).find((name) => name.startsWith("activity-"));
  const { editCount, readCount } = JSON.parse(fs.readFileSync(path.join(telemetryDir, "collector", activity), "utf8"));
  assert.deepEqual([editCount, readCount], [2, 1], "edits, patches and reads are counted");
}

console.log("opencode provider: permissions and policies, schema-valid config, strict JSON merge, agent-shell env, MCP, command check, version gate, service switches, doctor findings, and token reader all hold");
