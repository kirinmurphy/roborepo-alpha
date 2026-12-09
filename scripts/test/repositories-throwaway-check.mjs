#!/usr/bin/env node
// Test and throwaway repositories do not outlive their use: auto-discovery never adds one from a
// temporary folder, and forgets one whose checkouts were all deleted. A repository the user decided
// something about, or one that may only be unplugged, is kept.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-throwaway-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const stateRoot = path.join(tmp, "state");
// The Runtime module reads its state root once, at import.
process.env.ROBOREPO_STATE_ROOT = stateRoot;

const {
  defaultRegistry, hideRepository, inspectCheckout, loadRegistry, pinRepository, recordDiscovery, registerLocalRoot,
  registerLocalRootPath, rootId, setAlias, setEnrollment, throwawayRepositoryIds, upsertRepository,
} = await import("../../modules/repositories/index.mjs");
const { recordRepositoryDiscovery } = await import("../cli/repositories.mjs");
const { setRepositorySourceEnabled } = await import("../cli/repository-sources.mjs");
const { isInTemporaryFolder } = await import("../cli/temporary-folders.mjs");
const { refreshDeveloperRuntimeSnapshot } = await import("../cli/developer-runtime.mjs");

// --- temporary folders come from the permission manifest ---
{
  const homeDir = "/Users/me";
  const temporary = (target) => isInTemporaryFolder(target, { homeDir });
  assert.equal(temporary("/private/tmp/probe"), true);
  assert.equal(temporary("/private/var/folders/ab/cdef/T/probe"), true, "`*` matches one folder name");
  assert.equal(temporary("/private/var/folders/ab/T/probe"), false, "and only one");
  assert.equal(temporary(`${homeDir}/.roborepo/scratch/topic/repo`), true);
  assert.equal(temporary(`${homeDir}/.roborepo/workspace`), false);
  assert.equal(temporary(`${homeDir}/projects/app`), false);
  assert.equal(temporary("/private/tmpfiles/app"), false, "a name that only starts the same is not inside");
  assert.equal(temporary(null), false);
}

// --- deleted or unplugged, against a filesystem listing only the folders that exist ---
const disk = (folders) => {
  const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  return {
    statSync: (target) => { if (!(target in folders)) throw missing(); return {}; },
    readdirSync: (target) => { if (!(target in folders)) throw missing(); return folders[target]; },
  };
};
const home = disk({ "/Users/me": ["projects"], "/Volumes": ["Macintosh HD"], "/Users/me/share": [".DS_Store"], "/media/me": ["other"] });
{
  const state = (target) => inspectCheckout(target, { fsApi: home }).state;
  assert.equal(state("/Users/me/.sandbox-x1/workspace"), "absent", "deleted along with its parent folder");
  assert.equal(state("/Volumes/Drive/code/app"), "unreadable", "an unplugged drive is not a deletion");
  assert.equal(state("/media/me/Drive/code/app"), "unreadable");
  assert.equal(state("/Users/me/share/code/app"), "unreadable", "a folder with nothing visible in it may be an unused mount point");
}

// --- which repositories are throwaways ---
{
  const registry = defaultRegistry();
  const now = "2026-12-01T00:00:00.000Z";
  let count = 0;
  const add = (name, roots, { sources = ["developer-runtime", "telemetry"], kind = "clone" } = {}) => {
    const id = name.startsWith("git:") ? name : `local:${name}`;
    upsertRepository(registry, { id, kind: id.split(":")[0], displayName: name.split("/").pop(), now });
    for (const source of sources) {
      recordDiscovery(registry, id, { source, ...(source === "repository-source" ? { sourceId: "folder" } : {}), evidence: "x", confidence: "high", now });
    }
    for (const root of roots) {
      const id16 = `root${count += 1}`;
      registerLocalRoot(registry, id, { rootId: id16, kind, now });
      registerLocalRootPath(registry, id, { rootId: id16, path: root, now });
    }
    return id;
  };
  const gone = "/Users/me/gone/app";
  const expected = [
    add("deleted", [gone]),
    add("git:github.com/me/deleted-with-remote", [gone]),
    add("temporary", ["/private/tmp/probe"]),
    add("temporary-worktrees", ["/private/tmp/a", "/private/tmp/b"], { kind: "worktree" }),
  ];
  add("present", ["/Users/me"]);
  add("one-checkout-left", [gone, "/Users/me"]);
  add("temporary-and-real", ["/private/tmp/probe", "/Users/me"]);
  add("unplugged", ["/Volumes/Drive/app"]);
  add("maybe-unmounted", ["/Users/me/share/app"]);
  add("only-worktrees", [gone], { kind: "worktree" });
  add("no-checkout", []);
  add("added-folder", [gone], { sources: ["developer-runtime", "repository-source"] });
  add("source-turned-off", [gone], { sources: ["telemetry"] });
  add("git:github.com/example/idle-checkout-fixture", ["/private/tmp/fixture"]);
  pinRepository(registry, add("pinned", [gone]), { pinned: true, now });
  hideRepository(registry, add("ignored", [gone]), { hidden: true, now });
  const restored = add("restored", [gone]);
  hideRepository(registry, restored, { hidden: true, now });
  hideRepository(registry, restored, { hidden: false, now });
  setEnrollment(registry, add("enrolled", [gone]), "plans", { enabled: true, now });
  setAlias(registry, add("renamed-from", [gone]), add("renamed-to", [gone]), { now });

  const isTemporary = (target) => target.startsWith("/private/tmp/");
  assert.deepEqual(throwawayRepositoryIds(registry, { isTemporary, fsApi: home }).sort(), expected.sort());
}

// --- a Runtime refresh applies both rules ---
{
  const temporaryRoot = path.join(tmp, "temporary");
  const projects = path.join(tmp, "projects");
  const checkout = (dir) => { fs.mkdirSync(path.join(dir, ".git"), { recursive: true }); return dir; };
  const running = (repositoryId, projectRoot) => ({ repositoryId, projectRoot, rootId: rootId(projectRoot), identityKind: "git", confidence: "high" });
  const REAL = "git:github.com/me/real";
  const PROBE = "git:github.com/me/probe";
  const DELETED = "git:github.com/me/deleted";
  const LEFTOVER = "git:github.com/me/leftover";
  for (const [repositoryId, dir] of [[DELETED, path.join(projects, "deleted")], [LEFTOVER, checkout(path.join(temporaryRoot, "leftover"))]]) {
    recordRepositoryDiscovery({
      repositoryId, kind: "git", displayName: path.basename(dir), source: "developer-runtime", evidence: "git-remote",
      confidence: "high", localRoot: rootId(dir), localRootPath: dir, stateRoot,
    });
  }
  setRepositorySourceEnabled({ id: "auto-discovery", enabled: true, stateRoot });
  const refresh = async (found) => {
    await refreshDeveloperRuntimeSnapshot({
      discover: async () => ({
        capabilities: { discovery: "supported" }, warnings: [], instances: [],
        composeProjectGit: new Map(found.map((project) => [project.repositoryId, project])),
      }),
      refreshGit: async () => {},
      isTemporary: (target) => target.startsWith(`${temporaryRoot}/`),
    });
    return Object.keys(loadRegistry({ stateRoot }).repositories).sort();
  };

  const real = running(REAL, checkout(path.join(projects, "real")));
  assert.deepEqual(await refresh([real, running(PROBE, checkout(path.join(temporaryRoot, "probe")))]), [REAL],
    "the running throwaway is not added, and the earlier leftovers are forgotten");
  assert.deepEqual(await refresh([running(DELETED, checkout(path.join(projects, "deleted")))]), [DELETED, REAL],
    "a forgotten repository returns once something runs in it again");

  // A repository known only through linked worktrees: its main checkout was never seen.
  const LINKED = "git:github.com/me/linked";
  const linkedWorktree = (name) => {
    const dir = path.join(projects, name);
    const gitDir = path.join(projects, "main", ".git", "worktrees", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${gitDir}\n`);
    fs.writeFileSync(path.join(gitDir, "commondir"), "../..\n");
    return dir;
  };
  const first = linkedWorktree("first");
  await refresh([running(LINKED, first)]);
  assert.deepEqual(loadRegistry({ stateRoot }).repositories[LINKED].localRoots.map((root) => root.kind), ["worktree"],
    "a linked worktree is never recorded as the main checkout");
  fs.rmSync(first, { recursive: true });
  // More worktrees, each caught mid-scan at a different point of being deleted, then gone.
  const adminDir = (dir) => path.join(projects, "main", ".git", "worktrees", path.basename(dir));
  const deletions = {
    "folder gone": (dir) => fs.rmSync(dir, { recursive: true }),
    ".git gone, folder left": (dir) => fs.rmSync(path.join(dir, ".git")),
    "Git's record gone": (dir) => fs.rmSync(adminDir(dir), { recursive: true }),
    "Git's record partly gone": (dir) => fs.rmSync(path.join(adminDir(dir), "commondir")),
  };
  for (const [stage, remove] of Object.entries(deletions)) {
    const dir = linkedWorktree("second");
    remove(dir);
    await refresh([{ ...running(LINKED, dir), git: { isWorktree: false } }]);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.ok((await refresh([])).includes(LINKED), `${stage}: a deleted worktree does not prove the main checkout was deleted`);
  }
}

console.log("repositories-throwaway-check passed");
