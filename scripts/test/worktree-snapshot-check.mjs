#!/usr/bin/env node
import { addPlansStore } from "./lib/plan-store-fixture.mjs";
import assert from "node:assert/strict";
import { createWorktreeSnapshot } from "./helpers/worktree-snapshot-fixture.mjs";
import { ageWorktrees } from "./lib/worktree-age.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { GIT_MAX_BUFFER, GIT_MAX_BINARY_BUFFER, runGitProcessSync, runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { removeWorktree, retryBranchRetirement } from "../../modules/repositories/worktree-removal.mjs";
import { restoreWorktreeSnapshot, listWorktreeSnapshots, inventoryWorktree, readSnapshot, writeTree } from "../../modules/repositories/worktree-snapshot.mjs";
import { recordRepositoryDiscovery } from "../cli/repositories.mjs";
import { previewRepositoryWorktree, removeRepositoryWorktree, cleanupWorktrees } from "../cli/worktree-cleanup.mjs";
import { previewWorktreeDiscard } from "../../modules/repositories/worktree-discard.mjs";
import { readTransaction } from "../../modules/repositories/worktree-transactions.mjs";
import { linkedWorktrees } from "../../modules/repositories/worktree-inventory.mjs";
import { assessSnapshotPreservation, assessWorktreePreservation } from "../../modules/repositories/worktree-preservation.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-snapshot-test-")));
const restoreGitConfig = isolateGitConfig(root);
// Two days old, so work these fixtures merge landed longer ago than the automatic sweep waits.
const COMMITTED_AT = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: COMMITTED_AT } });
  assert.equal(result.status, 0, result.stderr);
  if (args[0] === "worktree" && args[1] === "add") ageWorktrees(cwd);
  return result.stdout.trim();
}
function write(cwd, name, bytes) { fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true }); fs.writeFileSync(path.join(cwd, name), bytes); }
try {
  const main = path.join(root, "repo"); fs.mkdirSync(main);
  git(main, "init", "-qb", "main");
  write(main, "seed", "seed\n"); git(main, "add", "."); git(main, "commit", "-qm", "seed");
  {
    const legacy = path.join(root, "legacy-artifacts");
    git(main, "worktree", "add", "-qb", "legacy-artifacts", legacy);
    write(legacy, ".gitignore", ".venv/\n__pycache__/\n*.egg-info/\nbuild/\nnode_modules/\n");
    write(legacy, "pyproject.toml", "[project]\nname = 'fixture'\n");
    const artifacts = [".venv/pyvenv.cfg", "__pycache__/cached.pyc", "fixture.egg-info/PKG-INFO", "build/output", "node_modules/output"];
    for (const file of artifacts) write(legacy, file, `legacy payload: ${file}\n`);
    const snapshot = await createWorktreeSnapshot(legacy, { pruneDisposable: false });
    assert.equal(snapshot.ok, true, snapshot.reason);
    const { manifest } = await readSnapshot(main, snapshot.ref);
    for (const file of artifacts) assert.ok(manifest.entries.some((entry) => entry.path === file), `${file} is captured`);
    const destination = path.join(root, "legacy-artifacts-restored");
    const restored = await restoreWorktreeSnapshot(main, snapshot.id, destination, { apply: true });
    assert.equal(restored.ok, true, restored.reason);
    for (const file of artifacts) assert.equal(fs.readFileSync(path.join(destination, file), "utf8"), `legacy payload: ${file}\n`, `${file} survives legacy verification and restore`);
    git(main, "update-ref", "-d", snapshot.ref, snapshot.commit);
    console.log("worktree snapshots: legacy disposable artifact payloads restored and verified");
  }
  const largeText = "x".repeat(GIT_MAX_BUFFER + 1024);
  const largeBlob = await runGitProcess(main, ["hash-object", "-w", "--stdin"], { input: largeText });
  assert.equal(largeBlob.ok, true);
  const blobArgs = ["cat-file", "blob", largeBlob.stdout.trim()];
  assert.equal((await runGitProcess(main, blobArgs)).ok, false, "small reads retain the default bound");
  for (const result of [await runGitProcess(main, blobArgs, { maxBuffer: GIT_MAX_BINARY_BUFFER }), runGitProcessSync(main, blobArgs, { maxBuffer: GIT_MAX_BINARY_BUFFER })]) {
    assert.equal(result.ok, true, result.error);
    assert.equal(result.stdout.length, largeText.length, "async and sync reads accept a larger bound");
    assert.ok(result.stdout === largeText, "bulk blob bytes are preserved");
  }
  const initialTip = git(main, "rev-parse", "HEAD");
  const explicitMergeBase = spawnSync("git", ["merge-tree", "--write-tree", `--merge-base=${initialTip}`, initialTip, initialTip], { cwd: main, encoding: "utf8" }).status === 0;
  const work = path.join(root, "feature"); git(main, "worktree", "add", "-qb", "feature", work);
  write(work, "code", "feature\n"); git(work, "add", "code"); git(work, "commit", "-qm", "feature");
  git(main, "merge", "--squash", "feature"); git(main, "commit", "-qm", "squash");
  const cleanProof = await assessWorktreePreservation(work, { branch: "feature" });
  assert.equal(cleanProof.state, "preserved", JSON.stringify(cleanProof));
  {
    fs.mkdirSync(path.join(work, "empty"));
    const before = (await inventoryWorktree(work)).fingerprint;
    let hashes = 0;
    let merges = 0;
    const proof = await assessWorktreePreservation(work, { branch: "feature", runGit: (cwd, args, options) => {
      if (args[0] === "hash-object") hashes++;
      if (args[0] === "merge-tree") merges++;
      return runGitProcess(cwd, args, options);
    } });
    assert.equal(proof.state, "preserved", JSON.stringify(proof));
    assert.equal(proof.hasLocalContent, false, "empty directories alone do not require preservation");
    assert.deepEqual(proof.remainingPaths, []);
    assert.ok(merges >= 1, "committed landing is still checked");
    assert.equal(hashes, 0, "unchanged filesystem blobs already exist in the assessed trees");
    assert.equal((await inventoryWorktree(work)).fingerprint, before, "assessment does not change local state");
  }
  write(work, "code", "staged\n"); git(work, "add", "code"); write(work, "code", "unstaged\n");
  write(work, "binary", Buffer.from([0, 255, 254, 10]));
  write(work, "large-binary", Buffer.alloc(2 * 1024 * 1024, 0xff));
  write(work, ".gitignore", "valuable/\nnode_modules/\n");
  write(work, "valuable/secret", "private bytes\n"); write(work, "node_modules/disposable", "excluded\n");
  fs.symlinkSync("/outside/target", path.join(work, "link"));
  const rawLinkTarget = Buffer.from([0x66, 0x80]);
  fs.symlinkSync(rawLinkTarget, path.join(work, "raw-link"));
  write(work, "executable", "#!/bin/sh\nexit 1\n"); fs.chmodSync(path.join(work, "executable"), 0o755);
  const status = git(work, "status", "--porcelain");
  const objects = git(work, "count-objects", "-v");
  const assessment = await assessWorktreePreservation(work, { branch: "feature" });
  assert.equal(assessment.state, explicitMergeBase ? "remaining" : "unknown", JSON.stringify(assessment));
  assert.equal(git(work, "count-objects", "-v"), objects, "assessment writes no persistent objects");
  assert.equal(git(work, "status", "--porcelain"), status, "assessment leaves index and files untouched");
  const invalidRef = "refs/roborepo/worktree-archives/00000000-0000-4000-8000-000000000001";
  git(main, "update-ref", invalidRef, initialTip);
  const snapshot = await createWorktreeSnapshot(work);
  assert.equal(snapshot.ok, true, snapshot.reason);
  assert.equal(git(work, "status", "--porcelain"), status);
  git(main, "update-ref", "-d", invalidRef);
  const listed = await listWorktreeSnapshots(main);
  assert.equal(listed[0].id, snapshot.id);
  const symlinkParent = path.join(root, "destination-link"); fs.symlinkSync(main, symlinkParent);
  assert.equal((await restoreWorktreeSnapshot(main, snapshot.id, path.join(symlinkParent, "unsafe"), { apply: true })).ok, false);
  assert.equal(fs.existsSync(path.join(main, "unsafe")), false);
  const originalManifest = JSON.parse(git(main, "show", `${snapshot.ref}:manifest.json`));
  const paddedManifest = { ...originalManifest, padding: largeText };
  const paddedBlob = await runGitProcess(main, ["hash-object", "-w", "--stdin"], { input: JSON.stringify(paddedManifest) });
  assert.equal(paddedBlob.ok, true);
  const paddedTree = await runGitProcess(main, ["mktree"], { input: git(main, "ls-tree", snapshot.ref).replace(/([a-f0-9]+)(\tmanifest\.json)/, `${paddedBlob.stdout.trim()}$2`) + "\n" });
  assert.equal(paddedTree.ok, true);
  const paddedCommit = git(main, "commit-tree", paddedTree.stdout.trim(), "-p", originalManifest.tip, "-m", "large manifest");
  assert.equal((await readSnapshot(main, paddedCommit)).manifest.padding.length, largeText.length, "large manifests can be fully verified");
  // A matching fingerprint is only a candidate; invalid payloads cannot be reused.
  const corruptManifest = structuredClone(originalManifest);
  corruptManifest.index[0].checksum = "0".repeat(64);
  const corruptBlob = await runGitProcess(main, ["hash-object", "-w", "--stdin"], { input: JSON.stringify(corruptManifest) });
  assert.equal(corruptBlob.ok, true);
  const corruptTree = await runGitProcess(main, ["mktree"], { input: git(main, "ls-tree", snapshot.ref).replace(/([a-f0-9]+)(\tmanifest\.json)/, `${corruptBlob.stdout.trim()}$2`) + "\n" });
  assert.equal(corruptTree.ok, true);
  git(main, "update-ref", invalidRef, git(main, "commit-tree", corruptTree.stdout.trim(), "-p", originalManifest.tip, "-m", "corrupt matching capture"));
  const reused = await createWorktreeSnapshot(work);
  assert.equal(reused.ok, true, reused.reason);
  assert.equal(reused.ref, snapshot.ref, "only a fully verified capture is reused");
  assert.equal(reused.reused, true);
  git(main, "update-ref", "-d", invalidRef);
  for (const hostile of ["../escape", ".git/config", "CON", "Link/child"]) {
    const id = "00000000-0000-4000-8000-000000000000";
    const manifest = structuredClone(originalManifest); manifest.id = id;
    manifest.entries[0].path = hostile;
    if (hostile === "Link/child") manifest.entries.push({ path: "Link", mode: "120000", layer: "untracked", oid: manifest.index[0].oid, checksum: manifest.index[0].checksum });
    const hash = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: main, encoding: "utf8", input: JSON.stringify(manifest) });
    assert.equal(hash.status, 0);
    const payload = git(main, "ls-tree", snapshot.ref).replace(/([a-f0-9]+)(\tmanifest\.json)/, `${hash.stdout.trim()}$2`);
    const tree = spawnSync("git", ["mktree"], { cwd: main, encoding: "utf8", input: payload + "\n" }); assert.equal(tree.status, 0, tree.stderr);
    const forged = git(main, "commit-tree", tree.stdout.trim(), "-p", manifest.tip, "-m", "hostile snapshot fixture");
    git(main, "update-ref", `refs/roborepo/worktree-archives/${id}`, forged);
    const rejected = await restoreWorktreeSnapshot(main, id, path.join(root, "hostile-restore"), { apply: true });
    assert.equal(rejected.ok, false, hostile); assert.equal(fs.existsSync(path.join(root, "hostile-restore")), false, hostile);
    git(main, "update-ref", "-d", `refs/roborepo/worktree-archives/${id}`);
  }
  const destination = path.join(root, "restored");
  const preview = await restoreWorktreeSnapshot(main, snapshot.id, destination);
  assert.equal(preview.action, "preview", JSON.stringify(preview));
  assert.equal(fs.existsSync(destination), false);
  const restored = await restoreWorktreeSnapshot(main, snapshot.id, destination, { apply: true });
  assert.equal(restored.ok, true, restored.reason);
  assert.equal(fs.readFileSync(path.join(destination, "code"), "utf8"), "unstaged\n");
  assert.equal(git(destination, "show", ":code"), "staged");
  assert.deepEqual(fs.readFileSync(path.join(destination, "binary")), Buffer.from([0, 255, 254, 10]));
  assert.deepEqual(fs.readFileSync(path.join(destination, "large-binary")), Buffer.alloc(2 * 1024 * 1024, 0xff));
  assert.equal(fs.readFileSync(path.join(destination, "valuable/secret"), "utf8"), "private bytes\n");
  assert.equal(fs.readlinkSync(path.join(destination, "link")), "/outside/target");
  assert.deepEqual(fs.readlinkSync(path.join(destination, "raw-link"), { encoding: "buffer" }), rawLinkTarget);
  assert.equal(fs.statSync(path.join(destination, "executable")).mode & 0o111, 0o111);
  assert.equal(fs.statSync(path.join(destination, "empty")).isDirectory(), true, "meaningful empty directories survive restore");
  assert.equal(fs.existsSync(path.join(destination, "node_modules")), false);
  assert.equal((await restoreWorktreeSnapshot(main, snapshot.id, destination, { apply: true })).ok, false);
  // An index-only unique version survives assessment even when the filesystem cancels it.
  write(work, "code", "feature\n");
  assert.equal((await assessWorktreePreservation(work, { branch: "feature" })).state, explicitMergeBase ? "remaining" : "unknown");
  git(work, "config", "filter.evil.clean", `touch ${path.join(root, "executed")}`);
  const refused = await createWorktreeSnapshot(work);
  assert.equal(refused.ok, false); assert.match(refused.reason, /driver configuration/);
  assert.equal(fs.existsSync(path.join(root, "executed")), false);
  git(work, "config", "--remove-section", "filter.evil");
  git(work, "update-index", "--assume-unchanged", "code");
  await assert.rejects(() => inventoryWorktree(work), /index flag/);
  git(work, "update-index", "--no-assume-unchanged", "code");
  for (const shape of ["redundant", "directory-only", "deletion", "rename", "binary", "mode", "file-move", "conflict", "concurrent-file", "concurrent-index", "concurrent-tip", "concurrent-config", "concurrent-base"]) {
    const repo = path.join(root, shape); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main");
    write(repo, "seed", "seed\n");
    git(repo, "add", "."); git(repo, "commit", "-qm", "seed");
    // Automatic cleanup acts only in the repository's own folder, <worktreeRoot>/<repo name>.
    addPlansStore(repo, { "plans-config.json": JSON.stringify({ worktreeRoot: path.join(root, "trees") }) });
    const checkout = path.join(root, "trees", shape, `${shape}-work`); git(repo, "worktree", "add", "-qb", "feature", checkout);
    write(checkout, "code", "feature\n");
    if (shape === "file-move") write(checkout, "notes/review/story.md", "---\nid: abc12345\n---\n\n# Story\n");
    git(checkout, "add", "."); git(checkout, "commit", "-qm", "feature");
    git(repo, "merge", "--squash", "feature"); git(repo, "commit", "-qm", "squash");
    if (shape === "deletion") { fs.unlinkSync(path.join(repo, "code")); git(repo, "add", "code"); }
    else if (shape === "rename") git(repo, "mv", "code", "renamed");
    else if (shape === "mode") { fs.chmodSync(path.join(repo, "code"), 0o755); git(repo, "add", "code"); }
    else if (shape === "file-move") {
      fs.mkdirSync(path.join(repo, "notes/completed"));
      git(repo, "mv", "notes/review/story.md", "notes/completed/story.md");
      write(repo, "notes/completed/story.md", "---\nid: abc12345\n---\n\n# Story\n\nEvidence on base\n");
      git(repo, "add", ".");
    } else { write(repo, "code", shape === "binary" ? Buffer.from([0, 255, 1]) : "redundant\n"); git(repo, "add", "code"); }
    git(repo, "commit", "-qm", "later base change");
    if (shape === "deletion") { fs.unlinkSync(path.join(checkout, "code")); git(checkout, "add", "code"); }
    else if (shape === "rename") git(checkout, "mv", "code", "renamed");
    else if (shape === "mode") { fs.chmodSync(path.join(checkout, "code"), 0o755); git(checkout, "add", "code"); }
    else if (shape === "file-move") write(checkout, "notes/review/story.md", fs.readFileSync(path.join(repo, "notes/completed/story.md")));
    else if (shape === "directory-only") {
      fs.mkdirSync(path.join(checkout, "generated/packages/__char_test_pkg__/claude"), { recursive: true });
      assert.equal(git(checkout, "status", "--porcelain"), "", "directory-only local content is invisible to Git status");
    }
    else { write(checkout, "code", fs.readFileSync(path.join(repo, "code"))); git(checkout, "add", "code"); }
    if (shape === "conflict") { write(checkout, "code", "conflicting local work\n"); git(checkout, "add", "code"); }
    if (shape === "concurrent-file") fs.mkdirSync(path.join(checkout, "empty"));
    const proof = await assessWorktreePreservation(checkout, { branch: "feature" });
    if (shape === "directory-only") {
      const [row] = await cleanupWorktrees({ cwd: repo, apply: true, stateRoot: path.join(root, "directory-only-cleanup-state"), discover: async () => ({ instances: [] }) });
      assert.equal(proof.state, "preserved", JSON.stringify(proof));
      assert.deepEqual(row.remainingPaths, []);
      assert.equal(row.action, "removed", JSON.stringify(row));
      assert.equal(fs.existsSync(checkout), false);
      assert.equal(git(repo, "branch", "--list", "feature"), "");
      continue;
    }
    if (!explicitMergeBase) { assert.equal(proof.state, "unknown", JSON.stringify(proof)); assert.match(proof.reason, /merge-base|unknown option/); continue; }
    if (shape === "conflict") { assert.equal(proof.state, "unknown", JSON.stringify(proof)); assert.match(proof.reason, /conflict/); continue; }
    assert.equal(proof.state, "preserved", `${shape}: ${JSON.stringify(proof)}`);
    assert.equal(proof.hasLocalContent, true);
    assert.deepEqual(proof.remainingPaths, [], "absorbed local paths no longer remain");
    if (shape.startsWith("concurrent-")) {
      let surveys = 0;
      const rows = await cleanupWorktrees({ cwd: repo, apply: true, stateRoot: path.join(root, `${shape}-state`), discover: async () => {
        if (++surveys === 2) {
          if (shape === "concurrent-file") write(checkout, "empty/new-file", "new local work\n");
          if (shape === "concurrent-index") {
            const content = path.join(root, "unique-index-content"); fs.writeFileSync(content, "unique staged work\n");
            const blob = git(checkout, "hash-object", "-w", content);
            git(checkout, "update-index", "--cacheinfo", `100644,${blob},code`);
          }
          if (shape === "concurrent-tip") {
            const tip = git(checkout, "rev-parse", "HEAD");
            const next = git(checkout, "commit-tree", git(checkout, "rev-parse", "HEAD^{tree}"), "-p", tip, "-m", "concurrent commit");
            git(checkout, "update-ref", "refs/heads/feature", next, tip);
          }
          if (shape === "concurrent-config") git(checkout, "config", "core.fileMode", "false");
          if (shape === "concurrent-base") git(repo, "update-ref", "refs/heads/main", git(repo, "rev-list", "--max-parents=0", "HEAD"), git(repo, "rev-parse", "HEAD"));
        }
        return { instances: [] };
      } });
      assert.equal(surveys, 2, `${shape}: mutation occurs in the final survey`);
      assert.equal(rows[0].action, "kept", `${shape}: ${JSON.stringify(rows)}`);
      assert.equal(fs.existsSync(checkout), true, `${shape}: concurrent changes must retain checkout`);
      assert.deepEqual(await listWorktreeSnapshots(repo), [], `${shape}: no recovery ref is created`);
    }
    if (shape === "redundant") {
      const rows = await cleanupWorktrees({ cwd: repo, apply: true, stateRoot: path.join(root, `${shape}-cleanup-state`), discover: async () => ({ instances: [] }) });
      assert.equal(rows[0].action, "removed", JSON.stringify(rows));
      assert.deepEqual(await listWorktreeSnapshots(repo), [], "automatic cleanup creates no recovery refs");
      assert.equal(fs.existsSync(checkout), false);
    }
  }
  {
    const repo = path.join(root, "explicit"); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main"); git(repo, "remote", "add", "origin", "https://github.com/example/archive.git");
    write(repo, "seed", "seed\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "seed");
    const checkout = path.join(root, "explicit-work"); git(repo, "worktree", "add", "-qb", "feature", checkout);
    write(checkout, "code", "unmerged\n"); git(checkout, "add", "code"); git(checkout, "commit", "-qm", "unmerged work");
    write(checkout, "code", "staged\n"); git(checkout, "add", "code"); write(checkout, "code", "unstaged\n");
    write(checkout, "untracked", "remaining\n");
    const stateRoot = path.join(root, "explicit-state");
    const repositoryId = "git:github.com/example/archive";
    recordRepositoryDiscovery({ repositoryId, kind: "git", displayName: "archive", source: "developer-runtime", evidence: "git-remote", confidence: "high", localRoot: "main", localRootKind: "clone", localRootPath: repo, stateRoot });
    const discover = async () => ({ instances: [] });
    const [cliPreview] = await cleanupWorktrees({ cwd: repo, stateRoot, remove: "feature", confirm: true, discover });
    assert.equal(cliPreview.eligible, false, "cleanup cannot authorize unmerged work");
    assert.match(cliPreview.reason, /discard/);
    const portalPreview = await previewRepositoryWorktree({ repositoryId, branch: "feature", stateRoot, discover });
    assert.equal(portalPreview.action, "preview");
    assert.ok(portalPreview.receipt);
    assert.ok(portalPreview.groups.untracked.some((entry) => entry.path === "untracked"));
    write(checkout, "untracked", "concurrent edit\n");
    let stops = 0;
    const stop = async () => { stops++; return { ok: true, servers: [] }; };
    const stale = await removeRepositoryWorktree({ repositoryId, branch: "feature", stateRoot, receipt: portalPreview.receipt, stop });
    assert.equal(stale.action, "kept");
    assert.equal(stops, 0, "stale consent stops no servers");
    git(checkout, "config", "filter.evil.clean", "false");
    const filtered = await previewRepositoryWorktree({ repositoryId, branch: "feature", stateRoot, discover });
    assert.ok(filtered.receipt, "configured filters do not prevent raw consent inventory");
    const removed = await removeRepositoryWorktree({ repositoryId, branch: "feature", stateRoot, receipt: filtered.receipt, stop });
    assert.equal(removed.action, "removed", JSON.stringify(removed));
    assert.equal(stops, 1);
    assert.equal(fs.existsSync(checkout), false);
    assert.deepEqual(await listWorktreeSnapshots(repo), [], "explicit discard creates no recovery refs");
  }

  for (const outcome of ["retry", "moved", "occupied", "remove-failure"]) {
    const repo = path.join(root, `partial-${outcome}`); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main"); write(repo, "seed", "seed\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "seed");
    const checkout = path.join(root, `partial-${outcome}-work`); git(repo, "worktree", "add", "-qb", "feature", checkout);
    write(checkout, "pending", "untracked bytes\n");
    const tip = git(checkout, "rev-parse", "HEAD");
    const before = git(checkout, "status", "--porcelain");
    const stateRoot = path.join(root, `partial-${outcome}-state`);
    const worktree = linkedWorktrees(path.join(repo, ".git")).find((item) => item.branch === "feature");
    const preview = await previewWorktreeDiscard({ mainPath: repo, repositoryId: repo, worktree, stateRoot, scope: "all" });
    assert.ok(preview.receipt, JSON.stringify(preview));
    const transaction = readTransaction(stateRoot, preview.receipt);
    const authority = { scope: "all", digest: transaction.digest };
    const failStep = outcome === "remove-failure" ? "worktree" : "update-ref";
    const runGit = (cwd, args, options) => args[0] === failStep
      ? Promise.resolve({ ok: false, code: 1, stdout: "", error: "injected removal/retirement failure" }) : runGitProcess(cwd, args, options);
    const result = await removeWorktree(repo, worktree, { kind: "confirmed", stateRoot, tip, transaction, authority, runGit });
    assert.equal(result.ok, false);
    if (outcome === "remove-failure") {
      assert.equal(fs.existsSync(checkout), true); assert.equal(git(checkout, "status", "--porcelain"), before);
      assert.equal(readTransaction(stateRoot, preview.receipt).state, "applying", "ambiguous mutation cannot replay a receipt");
      continue;
    }
    assert.equal(fs.existsSync(checkout), false); assert.equal(git(repo, "rev-parse", "feature"), tip);
    if (outcome === "moved") {
      const next = git(repo, "commit-tree", git(repo, "rev-parse", "HEAD^{tree}"), "-p", tip, "-m", "concurrent branch work");
      git(repo, "update-ref", "refs/heads/feature", next, tip);
    }
    if (outcome === "occupied") {
      const live = path.join(root, "new-occupied-checkout");
      git(repo, "worktree", "add", live, "feature");
      write(live, "new-work", "new local bytes\n");
      const preview = await cleanupWorktrees({ cwd: repo, stateRoot, remove: "feature", confirm: true, discover: async () => ({ instances: [] }) });
      assert.equal(preview[0].path, live, "a live checkout takes precedence over old transaction retirement");
      assert.ok(preview[0].remainingPaths.includes("new-work"), JSON.stringify(preview));
      // Keep this fixture occupied so the mutation path exercises its normal lock guard.
      git(repo, "worktree", "lock", live);
    }
    assert.deepEqual(await listWorktreeSnapshots(repo), [], "partial cleanup creates no recovery refs");
    const rows = await cleanupWorktrees({ cwd: repo, stateRoot, remove: "feature", confirm: true, apply: true, discover: async () => ({ instances: [] }) });
    assert.equal(rows[0].action, outcome === "retry" ? "removed" : "kept", JSON.stringify(rows));
    if (outcome === "retry") {
      const again = await retryBranchRetirement(repo, "feature", { stateRoot, apply: true });
      assert.equal(again.action, "kept", "completed retry records carry no further deletion authority");
    } else assert.equal(git(repo, "show-ref", "--verify", "--quiet", "refs/heads/feature"), "");
  }
  {
    const repo = path.join(root, "bulk-inventory"); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main");
    for (let i = 0; i < 4800; i++) write(repo, `${String(i).padStart(4, "0")}-${"p".repeat(185)}`, "same bytes\n");
    git(repo, "add", "."); git(repo, "commit", "-qm", "many tracked paths");
    const inventory = await inventoryWorktree(repo);
    assert.equal(inventory.index.length, 4800, "repository-wide index reads exceed the small query bound");
    assert.ok(inventory.attributes.length > GIT_MAX_BUFFER, "repository-wide attribute reads exceed the small query bound");
  }
  {
    // A Git process that exits by itself just as its time limit stops it: exit 0 or 1, output cut short.
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const bin = path.join(root, "stopped-git-bin");
    write(bin, "git", `#!/bin/sh\ncase "$*" in *exit-when-stopped-*) ;; *) exec "${real}" "$@" ;; esac\ntrap 'exit '"\${*##*exit-when-stopped-}" TERM\necho partial\nsleep 1 &\nwait\n`);
    fs.chmodSync(path.join(bin, "git"), 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${before}`;
    try {
      for (const code of [0, 1]) {
        const stopped = await runGitProcess(main, ["rev-parse", `exit-when-stopped-${code}`], { timeoutMs: 300 });
        assert.deepEqual([stopped.ok, stopped.code, stopped.timedOut], [false, null, true], `a stopped process that exits ${code} is a timeout, never an answer`);
      }
    } finally { process.env.PATH = before; }
  }
  if (process.platform !== "win32") {
    // The first call fills the Git config guard's cache, so the second reaches the process start itself.
    const script = path.join(root, "no-file-handles.mjs");
    write(root, "no-file-handles.mjs", `
import fs from "node:fs";
const [moduleUrl, repo] = process.argv.slice(2);
const { runGitProcess } = await import(moduleUrl);
const first = await runGitProcess(repo, ["rev-parse", "HEAD"]);
const handles = [];
try { for (;;) handles.push(fs.openSync("/dev/null", "r")); } catch (err) { if (err.code !== "EMFILE") throw err; }
const starved = await runGitProcess(repo, ["rev-parse", "HEAD"]);
for (const handle of handles) fs.closeSync(handle);
console.log(JSON.stringify({ first, starved }));
`);
    const moduleUrl = new URL("../../modules/repositories/git-exec.mjs", import.meta.url).href;
    const child = spawnSync("sh", ["-c", 'ulimit -n 256; exec "$@"', "sh", process.execPath, script, moduleUrl, main], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const { first, starved } = JSON.parse(child.stdout);
    assert.equal(first.ok, true, first.error);
    assert.deepEqual([starved.ok, starved.code, starved.timedOut], [false, "EMFILE", false], `Git that cannot start for lack of file handles is a failed result, never an exception: ${starved.error}`);
  }
  if (explicitMergeBase) {
    const repo = path.join(root, "many-folders"); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main");
    write(repo, ".gitignore", "*.local.json\n");
    for (let i = 0; i < 300; i++) write(repo, `area-${i % 10}/part-${i % 60}/folder-${i}/file`, `${i}\n`);
    git(repo, "add", "."); git(repo, "commit", "-qm", "many folders");
    const checkout = path.join(root, "many-folders-work");
    git(repo, "worktree", "add", "-qb", "feature", checkout);
    write(checkout, "code", "feature\n"); git(checkout, "add", "."); git(checkout, "commit", "-qm", "feature");
    git(repo, "merge", "--squash", "feature"); git(repo, "commit", "-qm", "squash");
    for (const later of ["one", "two", "three"]) { write(repo, later, "later\n"); git(repo, "add", "."); git(repo, "commit", "-qm", later); }
    write(checkout, "settings.local.json", "{}\n");

    const counted = () => {
      const run = async (cwd, args, options) => { if (args[0] === "mktree") run.trees += 1; return runGitProcess(cwd, args, options); };
      run.trees = 0;
      return run;
    };
    const objects = git(checkout, "count-objects", "-v");
    // Three trees (baseline, index, filesystem), each four levels deep, whatever the number of
    // folders or of base commits to compare with.
    let runGit = counted();
    let proof = await assessWorktreePreservation(checkout, { branch: "feature", runGit });
    assert.deepEqual([proof.state, proof.reason, proof.remainingPaths], ["remaining", "local layers not absorbed within assessed history", ["settings.local.json"]], "an ignored file the base lacks still counts as remaining");
    assert.equal(runGit.trees, 12, "tree writes do not grow with folders or candidate commits");
    assert.equal(git(checkout, "count-objects", "-v"), objects, "batched trees stay in the temporary object folder");

    const { index, tip, entries } = await inventoryWorktree(checkout);
    const plainGit = (args, options) => runGitProcess(checkout, args, { timeoutMs: 10000, ...options });
    assert.equal(await writeTree(index, plainGit), git(checkout, "rev-parse", "HEAD^{tree}"), "a batched tree is the tree Git wrote");
    assert.equal(await writeTree([], plainGit), git(checkout, "hash-object", "-t", "tree", "/dev/null"), "no entries write the empty tree");

    // Kills the real Git process, so the reason comes from a real timeout.
    const stopAt = (subcommand) => (cwd, args, options) => runGitProcess(cwd, args, args[0] === subcommand ? { ...options, timeoutMs: 1 } : options);
    const unproven = "so it is not known whether this work is preserved";
    const whole = `the check reached its 9-second time limit before it finished, ${unproven}`;
    const oneStep = `one Git step of the check reached its 10-second time limit, ${unproven}`;
    const oids = new Map(index.map((entry) => [entry.path, entry.oid]));
    const manifest = { tip, index, entries: entries.map(({ bytes, ...entry }) => ({ ...entry, oid: oids.get(entry.path) || git(checkout, "hash-object", "-w", entry.path) })) };
    // `merge-tree` first runs in the landing scan, `mktree` only after it.
    for (const subcommand of ["mktree", "merge-tree"]) {
      for (const [timeoutMs, reason] of [[9000, whole], [30000, oneStep]]) {
        proof = await assessWorktreePreservation(checkout, { branch: "feature", timeoutMs, runGit: stopAt(subcommand) });
        assert.deepEqual([proof.state, proof.reason, proof.limitReached], ["unknown", reason, true], `a stopped ${subcommand} says a limit was reached`);
        proof = await assessSnapshotPreservation(checkout, manifest, { timeoutMs, runGit: stopAt(subcommand) });
        assert.deepEqual([proof.state, proof.reason], ["unknown", reason], `a stopped ${subcommand} says so for a recovery copy too`);
      }
    }
    proof = await assessWorktreePreservation(checkout, { branch: "feature", timeoutMs: 0 });
    assert.deepEqual([proof.state, proof.reason], ["unknown", `the check reached its 0-second time limit before it finished, ${unproven}`]);
    // Time runs out while files are read, after the last Git call before the walk has answered.
    const clock = Date.now;
    try {
      proof = await assessWorktreePreservation(checkout, { branch: "feature", timeoutMs: 9000, runGit: async (cwd, args, options) => {
        const result = await runGitProcess(cwd, args, options);
        if (args[0] === "ls-files" && args.includes("--ignored")) Date.now = () => clock() + 9000;
        return result;
      } });
    } finally { Date.now = clock; }
    assert.deepEqual([proof.state, proof.reason, proof.limitReached], ["unknown", whole, true], "a limit reached while listing files reads the same");
    const overflow = await runGitProcess(checkout, ["ls-files"], { maxBuffer: 10 });
    assert.deepEqual([overflow.ok, overflow.timedOut], [false, false], "an output overflow is not reported as a timeout");

    // The base later takes the same bytes: only then is the local file preserved.
    write(repo, "settings.local.json", "{}\n"); git(repo, "add", "-f", "settings.local.json"); git(repo, "commit", "-qm", "take the local file");
    runGit = counted();
    proof = await assessWorktreePreservation(checkout, { branch: "feature", runGit });
    assert.deepEqual([proof.state, proof.evidenceCommit], ["preserved", git(repo, "rev-parse", "HEAD")], proof.reason);
    assert.equal(runGit.trees, 12, "another candidate commit writes no more trees");
    console.log("worktree snapshots: many-folder trees are written in batches, and a reached limit is stated in words");
  }
  for (const format of ["sha1", "sha256"]) {
    const repo = path.join(root, `raw-identities-${format}`); fs.mkdirSync(repo);
    git(repo, "init", "-qb", "main", `--object-format=${format}`);
    write(repo, "seed", "seed\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "seed");
    const checkout = path.join(root, `raw-identities-${format}-work`);
    git(repo, "worktree", "add", "-qb", "feature", checkout);
    write(checkout, "code", "feature\n"); git(checkout, "add", "."); git(checkout, "commit", "-qm", "feature");
    git(repo, "merge", "--squash", "feature"); git(repo, "commit", "-qm", "squash");
    const binary = Buffer.from([0, 255, 128, 13, 10]);
    write(checkout, "code", binary); git(checkout, "add", "code");
    // Identical raw bytes at another path already exist in the index, regardless of file mode.
    write(checkout, "same-bytes", binary); fs.chmodSync(path.join(checkout, "same-bytes"), 0o755);
    write(checkout, "empty", "");
    fs.symlinkSync("raw-target", path.join(checkout, "link"));
    write(checkout, "code", Buffer.from([0, 254, 129, 13, 10]));
    write(checkout, "duplicate-unstaged", Buffer.from([0, 254, 129, 13, 10]));
    const before = (await inventoryWorktree(checkout)).fingerprint;
    const objects = git(checkout, "count-objects", "-v");
    const hashes = [];
    const proof = await assessWorktreePreservation(checkout, { branch: "feature", runGit: async (cwd, args, options) => {
      const result = await runGitProcess(cwd, args, options);
      if (args[0] === "hash-object") {
        assert.equal(result.ok, true, result.error);
        const expected = await runGitProcess(cwd, ["hash-object", "--stdin"], { input: options.input });
        assert.equal(expected.ok, true, expected.error);
        assert.equal(result.stdout.trim(), expected.stdout.trim(), "raw blob identities match Git");
        hashes.push(Buffer.from(options.input));
      }
      return result;
    } });
    assert.equal(proof.state, explicitMergeBase ? "remaining" : "unknown", JSON.stringify(proof));
    assert.equal(hashes.length, 3, "only unstaged binary, empty file, and symlink bytes require new objects");
    assert.ok(!hashes.some((bytes) => bytes.equals(binary)), "index blobs are reused across paths and modes");
    const [row] = await cleanupWorktrees({ cwd: repo, apply: true, stateRoot: path.join(root, `${format}-remaining-state`), discover: async () => ({ instances: [] }) });
    assert.equal(row.preservation, explicitMergeBase ? "remaining" : "unknown", JSON.stringify(row));
    assert.equal(row.action, "kept", "automatic cleanup keeps genuinely distinct staged and unstaged versions");
    assert.equal((await inventoryWorktree(checkout)).fingerprint, before);
    assert.equal(git(checkout, "count-objects", "-v"), objects, "raw identity checks publish no objects");
  }
  console.log("worktree snapshots: raw binary/staged/unstaged/ignored/symlink/mode round trip, preview nonmutation, refusal checks passed");
} finally { restoreGitConfig(); try { fs.rmSync(root, { recursive: true, force: true }); } catch (error) { console.error(`Fixture cleanup failed: ${error.message}`); process.exitCode = 1; } }
