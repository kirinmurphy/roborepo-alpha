#!/usr/bin/env node
// The worktree folder resolver and the entry decision every harness's worktree trust reads: which
// folder a repository's worktrees go in, and which folders an agent may enter without a prompt.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";

const fixture = createPlanFixture("roborepo-worktree-folder-");
const { resolveWorktreeFolder, worktreeEntryDecision } = await import("../../modules/repositories/worktree-folder.mjs");
const { rootId } = await import("../../modules/repositories/identity.mjs");
const home = fs.realpathSync(os.homedir());
assert.ok(home.startsWith(fixture.tmp), "the fixture owns the home folder");

const registryFor = (primary, root) => ({
  repositories: { "git:example/fixture": { localRoots: [{ rootId: rootId(fs.realpathSync(primary)) }], worktreeCleanup: { root } } },
});
const addWorktree = (repo, folder, branch) => {
  const target = path.join(folder, branch);
  fixture.git(repo, "worktree", "add", "--quiet", "-b", branch, target, "main");
  return fs.realpathSync(target);
};

try {
  // ---------------------------------------------------------------- resolver: each source in order
  const planned = fixture.repository("planned");
  const plannedFolder = fs.realpathSync(path.join(fixture.tmp, "worktree-root", "planned"));
  const confirmed = fs.mkdirSync(path.join(fixture.tmp, "confirmed"), { recursive: true }) && fs.realpathSync(path.join(fixture.tmp, "confirmed"));
  assert.deepEqual(resolveWorktreeFolder(planned), { folder: plannedFolder, source: "plan-store" });
  assert.deepEqual(resolveWorktreeFolder(planned, { registry: registryFor(planned, confirmed) }), { folder: plannedFolder, source: "plan-store" }, "the plans config wins over a confirmed folder");

  const plain = fixture.repository("plain", {}, { store: false });
  assert.deepEqual(resolveWorktreeFolder(plain, { registry: registryFor(plain, confirmed) }), { folder: confirmed, source: "confirmed" });
  assert.deepEqual(resolveWorktreeFolder(plain, { record: { worktreeCleanup: { root: confirmed } } }), { folder: confirmed, source: "confirmed" }, "a caller can pass the record itself");
  assert.deepEqual(resolveWorktreeFolder(plain), { folder: path.join(home, ".worktrees", "plain"), source: "default" }, "a folder that does not exist yet is returned as written");

  const stateRoot = path.join(home, ".roborepo");
  fs.mkdirSync(path.join(stateRoot, "repositories"), { recursive: true });
  const registry = await import("../../modules/repositories/registry.mjs");
  registry.updateRegistry({ stateRoot, mutate: (next) => {
    const id = "git:github.com/example/plain";
    registry.upsertRepository(next, { id, kind: "git", displayName: "plain" });
    registry.registerLocalRoot(next, id, { rootId: rootId(fs.realpathSync(plain)) });
    registry.setWorktreeCleanup(next, id, { root: confirmed });
    return true;
  } });
  assert.deepEqual(resolveWorktreeFolder(plain, { stateRoot }), { folder: confirmed, source: "confirmed" }, "a state root's registry supplies the confirmed folder");

  // A directory that changed repositories keeps a stale localRoots entry in its old record; the
  // current owner in the path index decides, so the old repository's folder never carries over.
  const plainRoot = rootId(fs.realpathSync(plain));
  const repointed = {
    repositories: {
      "git:example/old": { localRoots: [{ rootId: plainRoot }], worktreeCleanup: { root: confirmed } },
      "git:example/new": { localRoots: [{ rootId: plainRoot }] },
    },
    localRootPaths: { [plainRoot]: { path: plain, repositoryId: "git:example/new" } },
  };
  assert.equal(resolveWorktreeFolder(plain, { registry: repointed }).source, "default", "a repointed checkout does not inherit the old repository's folder");

  // ---------------------------------------------------------------- resolver: too-broad folders give way
  for (const broad of [home, path.parse(home).root, path.dirname(plain), plain]) {
    assert.equal(resolveWorktreeFolder(plain, { record: { worktreeCleanup: { root: broad } } }).source, "default", `${broad} is too broad to trust`);
  }
  assert.equal(resolveWorktreeFolder(path.join(fixture.tmp, "not-a-repo-anywhere")), null, "outside a Git checkout there is no folder");

  // A checkout whose Git directory lives elsewhere (a submodule, `--separate-git-dir`) has no folder:
  // the Git directory's parent is not the checkout, and its plans config is not this repository's.
  const separate = path.join(fixture.tmp, "separate-checkout");
  fixture.git(fixture.tmp, "init", "--quiet", "--separate-git-dir", path.join(fixture.tmp, "separate.git"), separate);
  assert.equal(resolveWorktreeFolder(separate), null, "a separate Git directory is not read as a checkout");

  // `worktreeRepoName` in the plans config names the folder under `worktreeRoot`.
  const renamed = fixture.repository("renamed", {}, { store: false });
  fixture.initStore(renamed, "custom-name");
  assert.equal(path.basename(resolveWorktreeFolder(renamed).folder), "custom-name", "the plans config's worktreeRepoName is honored");

  // ---------------------------------------------------------------- resolver: same answer from a linked worktree
  const plannedFeature = addWorktree(planned, plannedFolder, "feature");
  assert.deepEqual(resolveWorktreeFolder(plannedFeature), resolveWorktreeFolder(planned));

  // ---------------------------------------------------------------- entry decision: trusted
  assert.deepEqual(worktreeEntryDecision({ cwd: planned, target: plannedFeature }), { trusted: true, folder: plannedFolder });
  assert.equal(worktreeEntryDecision({ cwd: plannedFeature, target: plannedFeature }).trusted, true, "from inside a worktree too");
  assert.equal(worktreeEntryDecision({ cwd: plannedFolder, target: "feature" }).trusted, false, "a cwd outside any checkout is not a repository");
  assert.equal(worktreeEntryDecision({ cwd: planned, target: path.relative(planned, plannedFeature) }).trusted, true, "a relative target resolves against cwd");

  // ---------------------------------------------------------------- entry decision: not trusted
  const reasons = (cwd, target) => worktreeEntryDecision({ cwd, target }).reason;
  assert.equal(reasons(planned, fixture.storePath(planned)), "not-a-registered-worktree", "the plan store worktree");
  const unregistered = path.join(plannedFolder, "loose");
  fs.mkdirSync(unregistered);
  assert.equal(reasons(planned, unregistered), "not-a-registered-worktree", "an unregistered folder under the folder");
  const other = fixture.repository("other", {}, { store: false });
  const otherInPlanned = addWorktree(other, plannedFolder, "intruder");
  assert.equal(reasons(planned, otherInPlanned), "not-a-registered-worktree", "another repository's worktree under the folder");
  const outside = fixture.worktree(planned, "outside");
  assert.equal(reasons(planned, outside.path), "outside-worktree-folder", "a registered worktree outside the folder");
  const nonGit = fs.mkdtempSync(path.join(fixture.tmp, "plain-dir-"));
  assert.equal(reasons(nonGit, plannedFeature), "not-a-repository", "a non-Git cwd");
  assert.equal(reasons(planned, path.join(plannedFolder, "missing")), "target-not-found");
  assert.equal(worktreeEntryDecision({ cwd: planned }).trusted, false, "no target");
  assert.equal(worktreeEntryDecision({}).trusted, false, "no input");

  // A worktree of another repository nested inside the current checkout is not this repository's.
  const nested = addWorktree(other, planned, "nested");
  assert.equal(worktreeEntryDecision({ cwd: planned, target: nested }).trusted, false, "a nested worktree of another repository");

  // Unreadable `.git` administrative files read as untrusted, never as an error.
  const brokenRepo = fixture.repository("broken", {}, { store: false });
  const brokenFolder = path.join(home, ".worktrees", "broken");
  const brokenWorktree = addWorktree(brokenRepo, brokenFolder, "feature");
  assert.equal(worktreeEntryDecision({ cwd: brokenRepo, target: brokenWorktree }).trusted, true, "the default folder is trusted for a registered worktree");
  const gitdirFile = path.join(brokenRepo, ".git", "worktrees", "feature", "gitdir");
  const saved = fs.readFileSync(gitdirFile, "utf8");
  fs.writeFileSync(gitdirFile, "garbage\n");
  assert.equal(worktreeEntryDecision({ cwd: brokenRepo, target: brokenWorktree }).trusted, false, "an unreadable gitdir file");
  fs.writeFileSync(gitdirFile, saved);
  fs.chmodSync(path.join(brokenRepo, ".git", "worktrees"), 0o000);
  try {
    assert.equal(worktreeEntryDecision({ cwd: brokenRepo, target: brokenWorktree }).trusted, false, "an unreadable worktrees folder");
  } finally {
    fs.chmodSync(path.join(brokenRepo, ".git", "worktrees"), 0o755);
  }
  console.log("ok: worktree folder resolver and entry decision");
} finally {
  fixture.cleanup();
}
