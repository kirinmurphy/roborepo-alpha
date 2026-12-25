#!/usr/bin/env node
// Pins the Claude provider's `sandbox` settings key for default and overridden behaviors.
// Projection only: scripts/test/claude-sandbox-enforcement-check.mjs is the runtime evidence, and
// the coverage fixture below records what it last observed.
import assert from "node:assert/strict";
import fs from "node:fs";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { CLAUDE_SANDBOX_EXCLUDED_COMMANDS } from "../harnesses/claude/sandbox-settings.mjs";
import { DELIVERY_RECORD_FOLDERS } from "../harnesses/delivery-records.mjs";
import { claudePermissions } from "../harnesses/permissions-render.mjs";

const manifest = JSON.parse(fs.readFileSync(new URL("../../manifests/inventory/agent-permissions.json", import.meta.url)));
const claude = getHarnessProvider("claude");
const render = (current, overrides = {}) => claude.adapters.permissions.render(current, manifest, overrides, "settings.json", {});
const sandboxOf = (overrides) => JSON.parse(render("{}", overrides)).sandbox;

const secrets = manifest.behaviors.find((b) => b.id === "read-secrets");
const hosts = manifest.behaviors.find((b) => b.id === "reach-allowed-hosts");
const logUpload = manifest.behaviors.find((b) => b.id === "reach-claude-log-upload");

// The temporary locations under the home folder are listed for the sandbox directly; the absolute
// ones reach it through the write-scope Edit rules checked below.
const homeTemporaryFolders = manifest.temporaryLocations
  .filter((location) => location.harnesses.includes("claude"))
  .flatMap((location) => location.paths)
  .filter((folder) => folder.startsWith("~/"));
assert.ok(homeTemporaryFolders.includes("~/.roborepo/scratch"), "the agent scratch folder stays writable from the sandbox");

// Default: confined, prompt-free, CA bundles re-allowed, listed hosts reachable, and the claude
// program's own log upload refused so a `claude` command run from the shell does not prompt.
const defaults = sandboxOf();
assert.deepEqual(defaults, {
  enabled: true,
  autoAllowBashIfSandboxed: true,
  excludedCommands: [...CLAUDE_SANDBOX_EXCLUDED_COMMANDS],
  filesystem: { allowWrite: ["~/.npm", ...homeTemporaryFolders, ...DELIVERY_RECORD_FOLDERS], allowRead: secrets.readableExceptions },
  network: { allowLocalBinding: false, allowedDomains: hosts.hosts, deniedDomains: logUpload.hosts },
});
assert.deepEqual(logUpload.hosts, ["http-intake.logs.us5.datadoghq.com"]);
assert.ok(secrets.paths.includes("//**/*.pem"), "the exceptions exist because *.pem is denied");
assert.ok(secrets.readableExceptions.every((p) => p.endsWith(".pem") && p.startsWith("/")), "exceptions are absolute CA bundle paths");
assert.ok(!("strictAllowlist" in defaults.network), "unlisted hosts prompt rather than fail");
assert.ok(!defaults.filesystem.allowWrite.some((p) => p.includes("repo_plans")), "the plans store stays unwritable from the sandbox");
assert.deepEqual(DELIVERY_RECORD_FOLDERS, ["~/.roborepo/delivery/ci", "~/.roborepo/delivery/follow-up"]);
assert.deepEqual(defaults.filesystem.allowWrite.filter((p) => p.startsWith("~/.roborepo/") && !homeTemporaryFolders.includes(p)), DELIVERY_RECORD_FOLDERS, "only the delivery records are writable under ~/.roborepo besides scratch");

// The delivery records follow the scratch folders: a write scope at ask or deny grants neither.
for (const bucket of ["ask", "deny"]) {
  const allowWrite = sandboxOf({ behaviors: { "write-scope": bucket } }).filesystem.allowWrite;
  assert.ok(!allowWrite.some((p) => p.startsWith("~/.roborepo/")), `write-scope ${bucket} grants no ~/.roborepo folder`);
}

// Writable temp folders and unreadable credentials reach the sandbox through the permission rules
// Claude merges into it, so the permissions key must keep carrying them.
const permissions = JSON.parse(render("{}")).permissions;
assert.ok(permissions.allow.includes("Edit(//tmp/**)"), "write-scope Edit allows feed the sandbox's writable paths");
assert.ok(permissions.deny.includes("Read(//**/*.pem)"), "read-secrets Read denies feed the sandbox's denied paths");

// Defaults changed with the sandbox. Deletes run prompt-free because the sandbox confines them, and
// branch switches run outside it because the desktop app skips ask rules for sandboxed commands.
// Merging a pull request prompts rather than being refused; gh runs outside the sandbox anyway.
const bucketOf = (rule) => ["allow", "ask", "deny"].filter((key) => permissions[key].includes(rule));
// push-code at ask renders no Claude rule: an ask rule would outrank the protected-branch hook's
// approval of a verified push. The force variants stay denied, and an explicit allow or deny renders.
// The bot setup reads a token, so agents are denied both its forms; both status forms only read.
for (const form of ["roborepo git github", "roborepo github"]) {
  assert.deepEqual(bucketOf(`Bash(${form} setup:*)`), ["deny"], `${form} setup is denied to agents`);
  assert.deepEqual(bucketOf(`Bash(${form} status:*)`), ["allow"], `${form} status is allowed`);
}
assert.deepEqual(bucketOf("Bash(git push:*)"), [], "push-code ask is left to the hook");
assert.deepEqual(bucketOf("Bash(git push --force:*)"), ["deny"], "force pushes stay denied");
for (const bucket of ["allow", "deny"]) {
  const overridden = claudePermissions(manifest, { behaviors: { "push-code": bucket } });
  assert.ok(overridden[bucket].includes("Bash(git push:*)"), `push-code ${bucket} still renders`);
}
assert.deepEqual(bucketOf("Bash(rm:*)"), ["allow"], "delete-files allows rm");
assert.deepEqual(bucketOf("Bash(git rm:*)"), ["allow"], "delete-files allows git rm");
assert.deepEqual(bucketOf("Bash(gh pr merge:*)"), ["deny"], "merge-pull-requests denies");
assert.deepEqual(bucketOf("Bash(gh api:*)"), ["deny"], "the rest of change-github-directly stays denied");
assert.deepEqual(bucketOf("Bash(roborepo plans sync-base:*)"), ["allow"], "plans sync-base runs without approval");
assert.deepEqual(bucketOf("Bash(roborepo plans stop-servers:*)"), ["allow"], "plan-close stops worktree servers without approval");
for (const verb of ["checkout", "switch"]) {
  assert.ok(defaults.excludedCommands.includes(`git ${verb} *`), `git ${verb} runs outside the sandbox`);
  assert.deepEqual(bucketOf(`Bash(git ${verb}:*)`), ["ask"], `git ${verb} keeps its ask rule`);
  assert.deepEqual(bucketOf(`Bash(git ${verb} main:*)`), ["deny"], `git ${verb} main stays denied`);
}

// Only the roborepo subcommands that cannot work in the sandbox leave it. The wrappers that launch
// other programs stay inside, or they would carry those programs out of it.
for (const cli of ["roborepo", "./bin/roborepo"]) {
  assert.ok(!defaults.excludedCommands.includes(`${cli} *`), `${cli} is not excluded wholesale`);
  for (const sub of ["plans", "delivery", "github status", "git github status", "git worktrees", "update", "web", "telemetry mark"]) {
    assert.ok(defaults.excludedCommands.includes(`${cli} ${sub} *`), `${cli} ${sub} runs outside the sandbox`);
  }
  for (const sub of ["agent-run", "run", "browser", "runtime", "telemetry", "telemetry status", "scratch", "git", "package"]) {
    assert.ok(!defaults.excludedCommands.includes(`${cli} ${sub} *`), `${cli} ${sub} stays sandboxed`);
  }
}

// Shell sandbox buckets.
assert.equal(sandboxOf({ behaviors: { "sandbox-shell": "ask" } }).autoAllowBashIfSandboxed, false, "ask keeps the sandbox but prompts");
assert.equal(sandboxOf({ behaviors: { "sandbox-shell": "ask" } }).enabled, true);
assert.deepEqual(sandboxOf({ behaviors: { "sandbox-shell": "deny" } }), { enabled: false }, "deny turns the sandbox off");

// Host list buckets.
const askHosts = sandboxOf({ behaviors: { "reach-allowed-hosts": "ask" } }).network;
assert.ok(!("allowedDomains" in askHosts), "ask leaves listed hosts to prompt");
assert.deepEqual(askHosts.deniedDomains, logUpload.hosts, "ask adds nothing to the denied hosts");
const deniedHosts = sandboxOf({ behaviors: { "reach-allowed-hosts": "deny" } }).network;
assert.deepEqual(deniedHosts.deniedDomains, [...hosts.hosts, ...logUpload.hosts], "deny refuses listed hosts");
assert.ok(!("allowedDomains" in deniedHosts));
assert.ok(!("deniedDomains" in sandboxOf({ behaviors: { "reach-claude-log-upload": "ask" } }).network), "ask lets the log upload prompt");
assert.deepEqual(
  sandboxOf({ behaviors: { "reach-claude-log-upload": "allow" } }).network.allowedDomains,
  [...hosts.hosts, ...logUpload.hosts],
  "allow joins the log upload to the allowed hosts",
);

// Without denied credentials there is nothing to carve the CA bundles out of.
for (const bucket of ["allow", "ask"]) {
  assert.ok(!("allowRead" in sandboxOf({ behaviors: { "read-secrets": bucket } }).filesystem), `read-secrets ${bucket}`);
}

// go-online stays Codex's switch: it never changes Claude's sandbox.
for (const bucket of ["allow", "ask", "deny"]) {
  assert.deepEqual(sandboxOf({ behaviors: { "go-online": bucket } }), defaults, `go-online ${bucket}`);
}

// Unrelated settings and hooks survive; a hand-edited sandbox is replaced; a second render is stable.
const current = JSON.stringify({
  theme: "dark",
  env: { KEEP: "1" },
  hooks: { Stop: [{ hooks: [{ type: "command", command: "echo user-hook" }] }] },
  sandbox: { enabled: false, excludedCommands: ["make *"], network: { allowLocalBinding: true } },
});
const first = render(current);
const parsed = JSON.parse(first);
assert.equal(parsed.theme, "dark");
assert.deepEqual(parsed.env, { KEEP: "1" });
assert.ok(parsed.hooks.Stop.some((entry) => entry.hooks.some((hook) => hook.command === "echo user-hook")), "user hooks are kept");
assert.ok(parsed.hooks.PreToolUse?.length, "core hooks are still merged");
assert.deepEqual(parsed.sandbox, defaults, "RoboRepo owns the sandbox key and replaces it whole");
assert.equal(render(first), first, "re-render is stable");

// A manifest with no shell-sandbox intent leaves the key as it found it.
const withoutSandbox = structuredClone(manifest);
withoutSandbox.behaviors = withoutSandbox.behaviors.filter((b) => b.kind !== "shell-sandbox");
const untouched = JSON.parse(claude.adapters.permissions.render(current, withoutSandbox, {}, "settings.json", {}));
assert.deepEqual(untouched.sandbox, JSON.parse(current).sandbox);

// The new kinds are Claude's alone: Codex output does not mention them.
const codex = getHarnessProvider("codex").adapters.permissions.render("", manifest, {}, "config.toml", {});
for (const [name, output] of [["codex", codex]]) {
  for (const host of hosts.hosts) assert.ok(!output.includes(host), `${name} ignores the allowed-host list`);
  for (const host of logUpload.hosts) assert.ok(!output.includes(host), `${name} ignores the log upload address`);
  for (const bundle of secrets.readableExceptions) assert.ok(!output.includes(bundle), `${name} ignores the CA exceptions`);
}
assert.ok(!permissions.allow.some((rule) => hosts.hosts.some((host) => rule.includes(host))), "hosts are not permission rules");

// No bucket of a Claude-only behavior changes Codex output, starting from a baseline
// with no ask anywhere (Codex's approval policy turns on any ask).
const noAsk = Object.fromEntries(manifest.behaviors.filter((b) => b.bucket === "ask").map((b) => [b.id, "allow"]));
const otherOutputs = (behaviors) => ["codex"].map((id) => getHarnessProvider(id).adapters.permissions.render("", manifest, { behaviors }, "out", {}));
const baseline = otherOutputs(noAsk);
assert.match(baseline[0], /approval_policy = "never"/, "the baseline has no ask");
for (const b of manifest.behaviors.filter((behavior) => behavior.claudeOnly)) {
  for (const bucket of ["allow", "ask", "deny"]) {
    assert.deepEqual(otherOutputs({ ...noAsk, [b.id]: bucket }), baseline, `${b.id} ${bucket} leaves Codex unchanged`);
  }
}

// The enforcement runner's last recorded observation.
const coverage = JSON.parse(fs.readFileSync(new URL("./fixtures/claude-sandbox/coverage.json", import.meta.url)));
assert.equal(coverage.schemaVersion, 1);
assert.ok(coverage.observations.length);
for (const observation of coverage.observations) {
  for (const key of ["date", "version", "platform", "policySource", "surface", "result", "controls"]) assert.ok(observation[key], `missing coverage field ${key}`);
  assert.equal(observation.platform, "darwin", "other platforms require independent enforcement evidence");
  assert.equal(observation.result, "passed");
  for (const control of ["temp write", "workspace write", "home write refused", "credential read refused", "CA bundle read", "allowed host connects", "excluded command unsandboxed", "missing-sandbox mutation"]) {
    assert.ok(observation.controls.includes(control), `coverage records ${control}`);
  }
}
assert.deepEqual(coverage.unverified, ["desktop app", "piped excluded commands", "unlisted hosts", "sandbox-shell ask", "reach-allowed-hosts ask and deny", "reach-claude-log-upload", "Linux", "Windows"]);

console.log("claude-sandbox-projection: ok");
