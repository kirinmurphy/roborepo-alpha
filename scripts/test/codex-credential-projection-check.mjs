#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import { getHarnessProvider } from "../harnesses/registry.mjs";
import { CODEX_FILENAME_WILDCARD_REPLACEMENTS, hasFilenameWildcard } from "../harnesses/codex/credential-permissions.mjs";

const manifest = JSON.parse(fs.readFileSync(new URL("../../manifests/inventory/agent-permissions.json", import.meta.url)));
const provider = getHarnessProvider("codex");
const coverage = JSON.parse(fs.readFileSync(new URL("./fixtures/codex-credentials/coverage.json", import.meta.url)));
assert.equal(coverage.schemaVersion, 1);
assert.ok(coverage.observations.length);
for (const observation of coverage.observations) {
  for (const key of ["date", "executableSource", "version", "platform", "policySource", "surface", "result"]) assert.ok(observation[key], `missing coverage field ${key}`);
  assert.equal(observation.platform, "darwin", "other platforms require independent enforcement evidence");
  assert.equal(observation.surface, "native sandbox commands and descendants", "process probes cannot certify product tools");
  assert.equal(observation.result, "passed");
  assert.deepEqual(observation.profiles, ["managed-workspace", "managed-read-only"]);
  assert.ok(observation.controls.includes("missing-denies mutation"));
  assert.ok(observation.controls.includes("unrestricted reads and writes"));
}
assert.deepEqual(coverage.unverified, ["desktop session policy", "product structured-read tools", "browser", "MCP", "escalated processes", "Linux", "Windows"]);
assert.deepEqual(coverage.unsupported, ["Codex path-specific ask"]);
assert.equal(getHarnessProvider("codex").manifest.capabilities.includes("permissions"), true, "unsupported path protection must not make the provider unloadable");
const patterns = manifest.behaviors.find((b) => b.id === "read-secrets").paths;
assert.equal(patterns.length, 15, "all credential forms must have independent enforcement fixtures");
// A filename wildcard in a Codex deny blocks folder deletion on macOS, so each one needs exact names.
for (const pattern of patterns.filter(hasFilenameWildcard)) {
  assert.ok(CODEX_FILENAME_WILDCARD_REPLACEMENTS[pattern], `${pattern} has a wildcard in its file name and no Codex replacement in credential-permissions.mjs`);
}
const toNative = (pattern) => pattern.replace(/^\/\//, "/");
const nativePatterns = patterns.flatMap((pattern) => CODEX_FILENAME_WILDCARD_REPLACEMENTS[pattern] ?? [pattern]).map(toNative);
const personalWildcards = new Set(["~/Downloads/**/*.pem", "~/Desktop/**/*.pem"]);
for (const pattern of nativePatterns) {
  assert.ok(!hasFilenameWildcard(pattern) || personalWildcards.has(pattern), `${pattern}: only personal folders keep a filename wildcard`);
}
assert.ok(!nativePatterns.includes("/**/cert.pem"), "public certificate bundles stay readable");
for (const write of ["allow", "deny", "ask"]) {
  for (const secrets of ["deny", "allow", "ask"]) {
    const overrides = { behaviors: { "write-files": write, "read-secrets": secrets } };
    const options = { workspaceRoots: ['/work/quoted"root', "~/work"], platform: "darwin" };
    const render = (current) => provider.adapters.permissions.render(current, manifest, overrides, "config.toml", options);
    const output = render("");
    for (const native of nativePatterns) {
      assert.equal(output.includes(`${JSON.stringify(native)} = "deny"`), secrets === "deny", `${write}/${secrets}: ${native}`);
    }
    assert.doesNotMatch(output, /"\/\*\*\/\*\.pem"|"\/\*\*\/\.env\.\*\.local"/, "no filename wildcard reaches every folder");
    assert.doesNotMatch(output, /\.env\.\*"|\.env\.(example|sample)"/);
    assert.doesNotMatch(output, /\/Users\/|\/home\//, "portable output never embeds a build home");
    assert.match(output, /approval_policy = "on-request"/);
    if (write === "allow" || secrets === "deny") assert.match(output, /enabled = false/);
    if (write === "allow") {
      assert.match(output, /extends = ":workspace"/);
      assert.ok(output.includes('"/work/quoted\\"root" = true'));
    } else {
      assert.match(output, /(?:default_permissions|extends) = ":read-only"/);
      assert.doesNotMatch(output, /workspace_roots|= "write"/);
    }
    if (secrets === "ask") assert.match(output, /path-specific prompting.*unsupported/i);
    assert.equal(render(output), output, "reapply is stable");
  }
}
const readOnlyOnline = provider.adapters.permissions.render("", manifest, {
  behaviors: { "write-files": "deny", "go-online": "allow" },
}, "config.toml");
assert.match(readOnlyOnline, /enabled = false/, "named read-only retains the built-in profile's disabled network");
const escapingManifest = structuredClone(manifest);
escapingManifest.behaviors.find((b) => b.id === "read-secrets").paths = ['~/quoted"/key.pem', '//**/back\\slash.pem'];
const escaped = provider.adapters.permissions.render("", escapingManifest, {}, "config.toml", { platform: "darwin" });
assert.ok(escaped.includes(`${JSON.stringify('~/quoted"/key.pem')} = "deny"`));
assert.ok(escaped.includes(`${JSON.stringify('/**/back\\slash.pem')} = "deny"`));
assert.throws(() => provider.adapters.permissions.render("", {
  behaviors: [{ id: "read-secrets", bucket: "deny", paths: ["relative/key"] }],
}, {}, "config.toml"), /Unsupported Codex credential anchor/);
// Linux: Codex refuses a root-anchored glob and starts no session, so each lands under ~ and /tmp.
const linux = provider.adapters.permissions.render("", manifest, {}, "config.toml", { platform: "linux" });
assert.doesNotMatch(linux, /"\/\*\*\//, "no root-anchored glob reaches Codex on Linux");
for (const native of nativePatterns.filter((pattern) => pattern.startsWith("/**/"))) {
  for (const root of ["~/**/", "/tmp/**/"]) assert.ok(linux.includes(`${JSON.stringify(root + native.slice(4))} = "deny"`), `Linux: ${root}${native.slice(4)}`);
}
for (const native of nativePatterns.filter((pattern) => !pattern.startsWith("/**/"))) assert.ok(linux.includes(`${JSON.stringify(native)} = "deny"`), `Linux keeps ${native}`);
assert.match(linux, /Linux: Codex refuses root-anchored globs/);
console.log(`codex-credential-projection: ok (15 patterns as ${nativePatterns.length} Codex paths, 9 intent/write combinations)`);
