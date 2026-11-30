#!/usr/bin/env node
// Backup status of a Local package folder: not kept anywhere, a Git working copy at each stage
// from no remote to pushed, an ignored folder inside a repo, and a folder under a sync client's
// root. Real Git repos in a temp folder; the home folder is passed in so sync roots are hermetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { backupSummary, localBackupStatus } from "../cli/package-source-backup.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-source-backup-"));
const home = path.join(tmp, "home");
function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
const status = (dir) => localBackupStatus(dir, { home });

try {
  assert.deepEqual(status(path.join(tmp, "nope")), { state: "missing" });

  const plain = path.join(home, "skills");
  fs.mkdirSync(plain, { recursive: true });
  assert.equal(status(plain).state, "local-only");
  assert.equal(backupSummary(status(plain)), "only on this computer");

  for (const [rel, provider] of [
    ["Library/Mobile Documents/com~apple~CloudDocs/pkgs", "iCloud Drive"],
    ["Library/CloudStorage/GoogleDrive-me/pkgs", "Cloud storage"],
    ["Dropbox (Personal)/pkgs", "Dropbox"],
    ["OneDrive - Work/pkgs", "OneDrive"],
  ]) {
    const dir = path.join(home, rel);
    fs.mkdirSync(dir, { recursive: true });
    assert.deepEqual(status(dir), { state: "synced", provider }, rel);
  }
  // The sync client's own root folder alone is not a package folder inside it.
  assert.equal(status(path.join(home, "Library", "CloudStorage")).state, "local-only");

  // A Git working copy, stage by stage.
  const remote = path.join(tmp, "remote.git");
  const repo = path.join(tmp, "repo");
  const pkgs = path.join(repo, "packages");
  fs.mkdirSync(pkgs, { recursive: true });
  git(repo, "init", "-q");
  fs.writeFileSync(path.join(pkgs, "a.md"), "a\n");
  assert.deepEqual([status(pkgs).state, status(pkgs).changes], ["git-uncommitted", 1]);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "a");
  assert.equal(status(pkgs).state, "git-no-remote");
  git(repo, "remote", "add", "origin", remote);
  assert.deepEqual([status(pkgs).state, status(pkgs).ahead], ["git-unpushed", null]);
  // The remote-tracking ref stands in for a push, so no push hook on this machine runs.
  const pushed = () => git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  pushed();
  git(repo, "branch", "-q", "-u", "origin/main");
  assert.deepEqual([status(pkgs).state, status(pkgs).upstream], ["git-backed-up", "origin/main"]);
  fs.writeFileSync(path.join(pkgs, "a.md"), "b\n");
  git(repo, "commit", "-q", "-am", "b");
  assert.deepEqual([status(pkgs).state, status(pkgs).ahead], ["git-unpushed", 1]);
  assert.equal(backupSummary(status(pkgs)), "1 commit not pushed");

  // Changes elsewhere in the repo do not put the package folder at risk.
  pushed();
  fs.writeFileSync(path.join(repo, "other.md"), "x\n");
  assert.equal(status(pkgs).state, "git-backed-up");

  // An ignored folder inside a repo is not kept by it.
  fs.writeFileSync(path.join(repo, ".gitignore"), "ignored/\n");
  fs.mkdirSync(path.join(repo, "ignored"));
  assert.equal(localBackupStatus(path.join(repo, "ignored"), { home }).state, "local-only");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok: package source backup status");
