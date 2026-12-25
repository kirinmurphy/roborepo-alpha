#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { addPlansStore } from "./lib/plan-store-fixture.mjs";
import { inventoryWorktree } from "../../modules/repositories/worktree-snapshot.mjs";
import { checkWorktreeRemoval } from "../../modules/repositories/worktree-guards.mjs";
import { cleanupWorktrees } from "../cli/worktree-cleanup.mjs";
import { ageWorktrees } from "./lib/worktree-age.mjs";
import { toInstance } from "../../modules/developer-runtime/instance-shape.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-artifacts-")));
const restoreConfig = isolateGitConfig(root);
let cwd;
// Two days old, so work these fixtures merge landed longer ago than the automatic sweep waits.
const COMMITTED_AT = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
function git(...args) {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: COMMITTED_AT } });
  assert.equal(result.status, 0, result.stderr);
  if (args[0] === "worktree" && args[1] === "add") ageWorktrees(cwd);
  return result.stdout;
}
function write(name, content = "fixture\n") {
  const file = path.join(cwd, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
try {
  function fixture(name) {
    cwd = path.join(root, name);
  fs.mkdirSync(cwd);
  git("init", "-qb", "main");
  write(".gitignore", ".venv/\n__pycache__/\n*.egg-info/\nbuild/\nnode_modules/\ntest-results/\nsrc/\nunknown file\n");
  write("pyproject.toml");
  write("nested/package.json", "{}\n");
  git("add", "."); git("commit", "-qm", "seed");
  for (const file of [".venv/pyvenv.cfg", "__pycache__/a.pyc", "pkg.egg-info/PKG-INFO", "build/output", "node_modules/output", "test-results/output", "nested/node_modules/output", "nested/test-results/output", "nested/build/output", "src/.venv/pyvenv.cfg"]) { if (name !== "symlink-root" || file !== ".venv/pyvenv.cfg") write(file); }
  }
  fixture("recognized");
  const guard = () => checkWorktreeRemoval({ worktree: { path: cwd, branch: "feature" }, kind: "automatic", landed: true, worktreeRoot: root, mainPath: path.join(root, "other"), currentPath: path.join(root, "other") });
  assert.equal((await inventoryWorktree(cwd)).entries.some((entry) => entry.path.startsWith(".venv/")), false, "Python environment is excluded from preservation inventory");
  assert.equal((await guard()).ok, true, "only recognized ignored artifacts permit cleanup");
  const all = await inventoryWorktree(cwd, { pruneDisposable: false });
  assert.ok(all.entries.some((entry) => entry.path === ".venv/pyvenv.cfg"), "legacy verification includes artifacts");
  for (const file of ["unknown file", "unshaped/build/output", "unshaped/node_modules/output", "__pycache__/source.py", "src/valuable"]) {
    fixture(`protected-${file.replaceAll("/", "-")}`);
    write(file);
    assert.equal((await guard()).ok, false, `${file} is protected`);
    assert.ok((await inventoryWorktree(cwd)).entries.some((entry) => entry.path === file), `${file} remains in preservation inventory`);
  }
  fixture("tracked");
  write("build/tracked"); git("add", "-f", "build/tracked"); git("commit", "-qm", "tracked build file");
  write("build/tracked", "changed\n");
  assert.ok((await inventoryWorktree(cwd)).entries.some((entry) => entry.path === "build/tracked" && entry.layer === "tracked"));
  assert.equal((await guard()).ok, false, "tracked descendants prevent artifact exemption");
  git("rm", "--cached", "build/tracked");
  assert.ok((await inventoryWorktree(cwd)).entries.some((entry) => entry.path === "build/tracked"), "HEAD-tracked descendants remain visible after staged removal");
  fixture("nested-git");
  write(".venv/child/.git", "gitdir: /nonexistent\n");
  assert.equal((await guard()).ok, false, "nested Git metadata prevents disposable classification");
  await assert.rejects(() => inventoryWorktree(cwd), /nested repository/);
  fixture("harness-scratch");
  fs.appendFileSync(path.join(cwd, ".gitignore"), ".claude/launch.json\n.claude/.cc-writes/\n.claude/settings.local.json\n");
  git("add", ".gitignore"); git("commit", "-qm", "ignore harness files");
  write(".claude/launch.json", "{}\n");
  fs.mkdirSync(path.join(cwd, ".claude/.cc-writes"), { recursive: true });
  assert.equal((await guard()).ok, true, "a harness's declared worktree scratch is disposable");
  assert.equal((await inventoryWorktree(cwd)).entries.some((entry) => entry.path === ".claude/launch.json"), false, "harness scratch is excluded from preservation inventory");
  write(".claude/settings.local.json", "{}\n");
  assert.equal((await guard()).ok, false, "an undeclared ignored harness file stays protected");
  fixture("symlink-child");
  const outside = path.join(root, "outside"); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, "safe"), "safe");
  fs.symlinkSync(outside, path.join(cwd, ".venv/link"));
  assert.equal((await guard()).ok, true, "symlinks inside artifacts are not traversed");
  fixture("symlink-root");
  fs.symlinkSync(outside, path.join(cwd, ".venv"));
  assert.equal((await guard()).ok, false, "environment symlink itself is protected");
  assert.equal(fs.readFileSync(path.join(outside, "safe"), "utf8"), "safe");
  console.log("worktree artifacts: passed");
  fixture("cleanup-main");
  const main = cwd;
  write("policy.txt", "worktree policy\n");
  git("add", "."); git("commit", "-qm", "worktree policy");
  // Automatic cleanup acts only in the repository's own folder, <worktreeRoot>/<worktreeRepoName>.
  addPlansStore(main, { "plans-config.json": JSON.stringify({ worktreeRoot: path.join(root, "trees"), worktreeRepoName: "cleanup-main" }) });
  const checkout = path.join(root, "trees", "cleanup-main", "artifact-cleanup-work");
  git("worktree", "add", "-qb", "artifact-cleanup", checkout);
  cwd = checkout;
  write("feature", "landed work\n"); git("add", "feature"); git("commit", "-qm", "feature");
  cwd = main;
  git("merge", "--squash", "artifact-cleanup"); git("commit", "-qm", "land feature");
  const recoveryBefore = git("for-each-ref", "--format=%(refname) %(objectname)", "refs/roborepo/");
  cwd = checkout;
  for (const file of [".venv/pyvenv.cfg", "__pycache__/cached.pyc", "fixture.egg-info/PKG-INFO", "build/output", "node_modules/output", "nested/node_modules/output", "nested/build/output", "src/.venv/pyvenv.cfg"]) write(file);
  fs.symlinkSync(outside, path.join(checkout, ".venv/link"));
  // An agent session listening from the checkout: a server unless it is the one running cleanup.
  // Built with discovery's own record builder, so the fixture cannot drift from the real shape
  // (the pid lives under `process`, not at the top level).
  const listener = (pid, port) => toInstance({ listener: { pid, address: "127.0.0.1", port, bindScope: "loopback", command: "node" }, identity: { identity: `repo:${checkout}`, projectRoot: checkout }, candidates: [], probe: null, cwd: checkout });
  const agentSession = async () => ({ instances: [listener(4242, 57091)] });
  const blocked = await cleanupWorktrees({ cwd: main, stateRoot: path.join(root, "cleanup-state"), apply: true, discover: agentSession, callerPids: [] });
  assert.equal(blocked.find((row) => row.branch === "artifact-cleanup")?.reason, "dev server running", "another session's listener keeps the checkout");
  const withServer = async () => ({ instances: [listener(4242, 57091), listener(5151, 3000)] });
  const stillBlocked = await cleanupWorktrees({ cwd: main, stateRoot: path.join(root, "cleanup-state"), apply: true, discover: withServer, callerPids: [4242] });
  assert.equal(stillBlocked.find((row) => row.branch === "artifact-cleanup")?.reason, "dev server running", "skipping the caller leaves another process in the checkout blocking");
  const rows = await cleanupWorktrees({ cwd: main, stateRoot: path.join(root, "cleanup-state"), apply: true, discover: agentSession, callerPids: [4242] });
  assert.equal(rows.find((row) => row.branch === "artifact-cleanup")?.action, "removed", JSON.stringify(rows));
  assert.equal(fs.existsSync(checkout), false, "recognized artifacts leave no stranded checkout");
  cwd = main;
  assert.equal(git("branch", "--list", "artifact-cleanup").trim(), "", "landed branch is retired");
  assert.equal(git("for-each-ref", "--format=%(refname) %(objectname)", "refs/roborepo/"), recoveryBefore, "cleanup creates no recovery refs");
  assert.equal(fs.readFileSync(path.join(outside, "safe"), "utf8"), "safe", "cleanup never follows artifact symlinks");
  console.log("worktree artifacts: automatic checkout and branch removal passed");
} finally {
  restoreConfig();
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (error) { console.error(`Fixture cleanup failed: ${error.message}`); process.exitCode = 1; }
}
