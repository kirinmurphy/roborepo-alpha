#!/usr/bin/env node
// The shared repository scope against a real served portal: a seeded registry, so the Plans and
// Agents routes answer for listed, ignored, and unknown keys. Route and resolver details are in
// repository-scope-check.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  URL_KEY_PATTERN, defaultRegistry, hideRepository, upsertRepository, writeRegistry,
  recordDiscovery, registerLocalRoot, registerLocalRootPath, rootId,
} from "../../modules/repositories/index.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "repository-scope-portal-"));
const ready = path.join(tmp, "ready");
const state = path.join(tmp, "state");

// Listed: SHARED and IDLE. Ignored: MULTI.
const SHARED = "git:github.com/acme/scope-shared";
const IDLE = "git:github.com/acme/scope-idle";
const MULTI = "git:github.com/acme/scope-ignored";

const registry = defaultRegistry();
for (const [id, displayName] of [[SHARED, "scope-shared"], [IDLE, "scope-idle"], [MULTI, "scope-ignored"]]) {
  upsertRepository(registry, { id, kind: "git", displayName, providerUrl: `https://github.com/acme/${displayName}` });
  // Seen now, so the repository is not aged out of the list.
  recordDiscovery(registry, id, { source: "manual", evidence: "configured-source", confidence: "high" });
}
hideRepository(registry, MULTI, { hidden: true });

// A repo with a real primary checkout for the Agents inspector routes.
const INSPECT = "git:github.com/acme/scope-inspect";
fs.mkdirSync(path.join(tmp, "scope-inspect"));
const inspectRoot = fs.realpathSync(path.join(tmp, "scope-inspect"));
// Git hooks export these; inherited, they would point the fixture's commands at the outer repo.
const fixtureGitEnv = { ...process.env };
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete fixtureGitEnv[key];
const runGit = (...args) => {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: inspectRoot, encoding: "utf8", env: fixtureGitEnv });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
};
runGit("init", "-q", "-b", "main");
runGit("remote", "add", "origin", "https://github.com/acme/scope-inspect.git");
fs.writeFileSync(path.join(inspectRoot, "CLAUDE.md"), "# Inspect me\n");
fs.mkdirSync(path.join(inspectRoot, ".claude"));
fs.writeFileSync(path.join(inspectRoot, ".claude", "settings.json"), JSON.stringify({ env: { TOKEN: "route-secret-value" } }));
runGit("add", "-A");
runGit("commit", "-q", "-m", "init");
upsertRepository(registry, { id: INSPECT, kind: "git", displayName: "scope-inspect", providerUrl: "https://github.com/acme/scope-inspect" });
registerLocalRoot(registry, INSPECT, { rootId: rootId(inspectRoot), kind: "primary" });
registerLocalRootPath(registry, INSPECT, { rootId: rootId(inspectRoot), path: inspectRoot });
writeRegistry({ stateRoot: state, registry });

let output = "";
const child = spawn(process.execPath, [path.join(root, "scripts/cli/main.mjs"), "web", "--no-open", "--port", "0", "--allow-zero-port"], {
  cwd: root,
  env: { ...process.env, HOME: tmp, ROBOREPO_STATE_ROOT: state, PORTAL_READY_FILE: ready },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (part) => { output += part; });
child.stderr.on("data", (part) => { output += part; });

try {
  const deadline = Date.now() + 60_000;
  while (!fs.existsSync(ready)) {
    if (child.exitCode != null || Date.now() > deadline) throw new Error(`test portal failed to start: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const port = fs.readFileSync(ready, "utf8").match(/ready:(\d+)/)[1];
  const get = async (urlPath) => {
    const response = await fetch(`http://127.0.0.1:${port}${urlPath}`);
    return { status: response.status, json: await response.json() };
  };
  // Selector data and scope keys are path-free.
  const { json: list } = await get("/api/repositories");
  assert.equal(JSON.stringify(list).includes(tmp), false, "repository list carries no local path");
  const keyOf = (displayName) => list.repositories.find((repository) => repository.displayName === displayName).urlKey;
  for (const repository of list.repositories) assert.match(repository.urlKey, URL_KEY_PATTERN);
  const sharedKey = keyOf("scope-shared");

  // Unavailable keys answer with the explicit status, never all plans and never a server error.
  const multiKey = registry.repositories[MULTI].urlKey;
  for (const value of [multiKey, "nope", "Bad%20Key", encodeURIComponent(SHARED)]) {
    const plans = await get(`/api/plans?repo=${value}`);
    assert.equal(plans.status, 404, `/api/plans?repo=${value}`);
    assert.equal(plans.json.error.code, "REPOSITORY_SCOPE_UNAVAILABLE");
  }
  assert.equal((await get("/api/plans?repo=_other")).status, 404, "_other is merely an unavailable scope");

  // Agents inspector routes: scoped only, primary checkout only, unavailable keys answer 404.
  const inspectKey = keyOf("scope-inspect");
  const inventory = await get(`/api/config/repository?repo=${inspectKey}`);
  assert.equal(inventory.status, 200);
  assert.equal(inventory.json.status, "ok");
  assert.equal(JSON.stringify(inventory.json).includes(inspectRoot), false, "the checkout path stays on the server");
  assert.deepEqual(inventory.json.checkout.head, { kind: "branch", name: "main" });
  assert.deepEqual(inventory.json.entries.map((entry) => entry.path).sort(), [".claude/settings.json", "CLAUDE.md"]);
  assert.equal(JSON.stringify(inventory.json).includes("route-secret-value"), false, "config values never reach the browser");
  const source = await get(`/api/config/repository/source?repo=${inspectKey}&id=${encodeURIComponent("claude:CLAUDE.md")}`);
  assert.equal(source.status, 200);
  assert.equal(source.json.content, "# Inspect me\n");
  const settingsSource = await get(`/api/config/repository/source?repo=${inspectKey}&id=${encodeURIComponent("claude:.claude/settings.json")}`);
  assert.equal(JSON.stringify(settingsSource.json).includes("route-secret-value"), false);
  assert.equal((await get(`/api/config/repository/source?repo=${inspectKey}&id=${encodeURIComponent("claude:../outside")}`)).status, 404);
  const noCheckout = await get(`/api/config/repository?repo=${sharedKey}`);
  assert.equal(noCheckout.json.status, "checkout-unavailable", "a repo without a recorded checkout reads no files");
  assert.equal(noCheckout.json.entries, undefined);
  assert.equal((await get("/api/config/repository")).status, 400, "All repos has no repo inventory");
  for (const value of ["nope", multiKey, "_other"]) {
    const response = await get(`/api/config/repository?repo=${value}`);
    assert.equal(response.status, 404, `/api/config/repository?repo=${value}`);
    assert.equal((await get(`/api/config/repository/source?repo=${value}&id=claude:CLAUDE.md`)).status, 404);
  }

  console.log("repository scope portal checks passed");
} finally {
  child.kill("SIGTERM");
  if (child.exitCode == null) await new Promise((resolve) => child.once("exit", resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
}
