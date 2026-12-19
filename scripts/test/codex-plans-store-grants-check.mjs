#!/usr/bin/env node
// Pins what a Codex profile adds for a repository: its worktree root, the exact Git paths a plans
// store commit and fetch write, and the Git paths `roborepo delivery worktree` and commits in its
// worktrees write, with each protected branch narrowed to read-only and hooks, config, and
// packed-refs left out. The grants were measured against `codex sandbox`; this check pins the
// rendered list, not native enforcement.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";

const fixture = createPlanFixture("roborepo-codex-store-grants-");
// The renders below read the protected branches from this process's environment.
delete process.env.ROBOREPO_PROTECTED_BRANCHES;
const home = path.join(fixture.tmp, "home");
process.env.ROBOREPO_STATE_ROOT = path.join(home, ".roborepo");
const { loadPermissionManifest, renderPermissionsTo } = await import("../cli/permissions-render.mjs");
const { getHarnessProvider } = await import("../harnesses/registry.mjs");

const codex = getHarnessProvider("codex");
const { codexSandboxWritablePaths } = await import("../harnesses/codex/index.mjs");
const fixedGrants = codexSandboxWritablePaths(loadPermissionManifest());
// Grants beyond the provider's fixed ones (the agent scratch folder), which every profile carries.
const storeGrants = (toml) => [...toml.matchAll(/^"(.+)" = "write"$/gm)].map((match) => match[1])
  .filter((grant) => !fixedGrants.includes(grant));
const configFile = path.join(home, ".codex", "config.toml");
fs.writeFileSync(configFile, "");
const render = (cwd, overrides = {}) => {
  renderPermissionsTo(home, { manifest: loadPermissionManifest(), overrides, cwd });
  return fs.readFileSync(configFile, "utf8");
};

try {
  const repo = fixture.repository("sample-repo");
  const common = fs.realpathSync(path.join(repo, ".git"));
  const toml = render(repo);

  // ---------------------------------------------------------------- roots
  // Codex renders the platform's default worktree trust; it has no roots method of its own.
  const root = fs.realpathSync(path.join(fixture.tmp, "worktree-root", "sample-repo"));
  assert.equal(codex.adapters.permissions.trustWorktreeFolder, undefined, "Codex uses the default");
  assert.ok(toml.includes(`[permissions.managed-workspace.workspace_roots]\n${JSON.stringify(root)} = true`));

  // ---------------------------------------------------------------- exact grants
  assert.ok(toml.includes('"~/.roborepo/scratch/**" = "write"'), "every workspace profile grants the scratch folder");
  // Codex lets a shell write inside a granted folder that exists, but not create it under ~/.roborepo.
  for (const grant of fixedGrants) assert.ok(fs.existsSync(grant.replace(/^~/, home).replace(/\/\*\*$/, "")), `the render makes ${grant}`);
  const grants = storeGrants(toml);
  const deliveryGrants = (dir) => ["worktrees/**", "refs/heads/**", "logs/refs/heads/**", "refs/remotes/**", "logs/refs/remotes/**", "FETCH_HEAD"].map((grant) => path.join(dir, grant));
  assert.deepEqual(grants, [
    path.join(common, "objects/**"),
    path.join(common, "worktrees/repo_plans/**"),
    path.join(common, "refs/heads/repo-plans"),
    path.join(common, "refs/heads/repo-plans.lock"),
    path.join(common, "logs/refs/heads/repo-plans"),
    path.join(common, "logs/refs/heads/repo-plans.lock"),
    path.join(common, "refs/remotes/origin/repo-plans"),
    path.join(common, "refs/remotes/origin/repo-plans.lock"),
    path.join(common, "logs/refs/remotes/origin/repo-plans"),
    path.join(common, "logs/refs/remotes/origin/repo-plans.lock"),
    ...deliveryGrants(common),
  ]);
  for (const forbidden of ["hooks", "config", "packed-refs"]) {
    assert.ok(!grants.some((grant) => grant === path.join(common, forbidden) || grant.startsWith(`${path.join(common, forbidden)}/`)), `${forbidden} must stay denied`);
  }

  // ---------------------------------------------------------------- protected branches and remote HEADs stay read-only
  const readOnlyGrants = (text) => [...text.matchAll(/^"(.+)" = "read"$/gm)].map((match) => match[1]);
  const lockedEntries = (dir, ref) => [ref, `${ref}.lock`, `logs/${ref}`, `logs/${ref}.lock`].map((entry) => path.join(dir, entry));
  const protectedEntries = (dir, branch) => lockedEntries(dir, `refs/heads/${branch}`);
  // The push guards read the remote's default branch from its HEAD, so it must not be repointed.
  const remoteHeadEntries = (dir, remote) => lockedEntries(dir, `refs/remotes/${remote}/HEAD`);
  assert.deepEqual(readOnlyGrants(toml), [...protectedEntries(common, "main"), ...protectedEntries(common, "master"), ...remoteHeadEntries(common, "origin")]);
  assert.ok(toml.indexOf('= "read"') > toml.lastIndexOf('= "write"'), "read-only entries follow the write grants they narrow");
  const { codexDeliveryGitGrants } = await import("../harnesses/codex/delivery-grants.mjs");
  fs.writeFileSync(path.join(common, "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/trunk\n");
  assert.deepEqual(
    codexDeliveryGitGrants({ cwd: repo, env: { ROBOREPO_PROTECTED_BRANCHES: "release, " } }).readOnly,
    [...["main", "master", "release", "trunk"].flatMap((branch) => protectedEntries(common, branch)), ...remoteHeadEntries(common, "origin")],
    "the remote's recorded default branch and ROBOREPO_PROTECTED_BRANCHES are protected too",
  );
  fixture.git(repo, "remote", "add", "upstream", path.join(fixture.tmp, "nowhere.git"));
  assert.deepEqual(
    codexDeliveryGitGrants({ cwd: repo, env: {} }).readOnly.slice(-8),
    [...remoteHeadEntries(common, "origin"), ...remoteHeadEntries(common, "upstream")],
    "a configured remote with no tracking refs yet still gets a read-only HEAD",
  );
  fixture.git(repo, "remote", "remove", "upstream");
  fs.writeFileSync(path.join(fixture.tmp, "included.config"), `[remote "mirror"]\n\turl = ${path.join(fixture.tmp, "nowhere.git")}\n[remote "pusher"]\n\tpushurl = ${path.join(fixture.tmp, "nowhere.git")}\n`);
  fixture.git(repo, "config", "include.path", path.join(fixture.tmp, "included.config"));
  assert.deepEqual(
    codexDeliveryGitGrants({ cwd: repo, env: {} }).readOnly.slice(-8),
    [...remoteHeadEntries(common, "mirror"), ...remoteHeadEntries(common, "pusher")],
    "a remote defined only in an included config, even by its push URL alone, still gets a read-only HEAD",
  );
  process.env.GIT_CONFIG = path.join(fixture.tmp, "empty.config");
  fs.writeFileSync(process.env.GIT_CONFIG, "");
  assert.ok(
    codexDeliveryGitGrants({ cwd: repo, env: {} }).readOnly.includes(path.join(common, "refs/remotes/mirror/HEAD")),
    "an inherited GIT_CONFIG does not hide the repository's remotes",
  );
  delete process.env.GIT_CONFIG;
  fixture.git(repo, "config", "--unset", "include.path");
  assert.ok(
    !codexDeliveryGitGrants({ cwd: repo, env: { ROBOREPO_PROTECTED_BRANCHES: "repo-plans" } }).readOnly.some((entry) => entry.includes("repo-plans")),
    "the plans branch stays writable for the store even when listed as protected",
  );
  process.env.ROBOREPO_PROTECTED_BRANCHES = "repo-plans";
  const listedPlans = render(repo);
  delete process.env.ROBOREPO_PROTECTED_BRANCHES;
  const keys = [...listedPlans.matchAll(/^"(.+)" = /gm)].map((match) => match[1]);
  assert.equal(new Set(keys).size, keys.length, "no path appears twice in the profile's filesystem table");
  fs.rmSync(path.join(common, "refs", "remotes", "origin", "HEAD"));
  fs.mkdirSync(path.join(common, "reftable"));
  assert.deepEqual(codexDeliveryGitGrants({ cwd: repo }), { writable: [], readOnly: [] }, "a reftable repository gets no ref grants");
  fs.rmSync(path.join(common, "reftable"), { recursive: true });

  // ---------------------------------------------------------------- same answer from a linked worktree
  const linked = path.join(fixture.tmp, "linked");
  fixture.git(repo, "worktree", "add", "--quiet", "-b", "feature", linked);
  assert.equal(render(linked), toml, "a linked worktree resolves the same repository");

  // ---------------------------------------------------------------- none when there is nothing to grant
  const readOnly = render(repo, { behaviors: { "write-files": "ask" } });
  assert.doesNotMatch(readOnly, /= "write"/, "a read-only profile grants no writes");
  assert.ok(readOnly.includes("[permissions.managed-read-only.filesystem]"), "the read-only case renders RoboRepo's own read-only profile");
  assert.doesNotMatch(readOnly, /= "read"/, "a read-only profile narrows no grant it never made");
  const unset = render(fixture.repository("no-store", {}, { store: false }));
  const noStoreCommon = fs.realpathSync(path.join(fixture.tmp, "no-store", ".git"));
  assert.deepEqual(storeGrants(unset), [path.join(noStoreCommon, "objects/**"), ...deliveryGrants(noStoreCommon)], "a repository with no store gets only the delivery grants");
  const defaultRoot = path.join(fs.realpathSync(home), ".worktrees", "no-store");
  assert.ok(unset.includes(`[permissions.managed-workspace.workspace_roots]\n${JSON.stringify(defaultRoot)} = true`), "a repository with no store gets its default worktree folder as a root");
  const outside = fs.mkdtempSync(path.join(fixture.tmp, "outside-"));
  const outsideToml = render(outside);
  assert.deepEqual(storeGrants(outsideToml), [], "outside a repository adds no grant");
  assert.doesNotMatch(outsideToml, /workspace_roots/, "outside a repository adds no root");

  // ---------------------------------------------------------------- reserved worktree as the cwd
  assert.deepEqual(
    codex.adapters.permissions.writablePaths({ cwd: fixture.storePath(repo) }),
    codex.adapters.permissions.writablePaths({ cwd: repo }),
  );
  console.log("ok: codex plans store grants");
} finally {
  fixture.cleanup();
}
