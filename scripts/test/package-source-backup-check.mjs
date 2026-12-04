#!/usr/bin/env node
// Backup status of a Local package folder: outside Git, a Git working copy at each stage from no
// remote to pushed, an ignored folder inside a repo, and a state Git can't read. A folder under a sync client's root is
// still just outside Git: its path can't prove it syncs. Real Git repos in a temp folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { backupSummary, localBackupStatus } from "../cli/package-source-backup.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-source-backup-"));
// A runner's or the developer's hooks must not run on the fixture commits.
const restoreGitConfig = isolateGitConfig(tmp);
const home = path.join(tmp, "home");
function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
const status = (dir) => localBackupStatus(dir);

try {
  assert.deepEqual(status(path.join(tmp, "nope")), { state: "missing" });

  const plain = path.join(home, "skills");
  fs.mkdirSync(plain, { recursive: true });
  assert.equal(status(plain).state, "no-git");
  assert.equal(backupSummary(status(plain)), "not in a Git repo");
  // A folder named like a sync client's is not taken as synced.
  const dropbox = path.join(home, "Dropbox", "pkgs");
  fs.mkdirSync(dropbox, { recursive: true });
  assert.deepEqual(status(dropbox), { state: "no-git" });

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
  assert.equal(backupSummary(status(pkgs)), "Git repo with no remote");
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
  assert.equal(status(path.join(repo, "ignored")).state, "no-git");

  // A state Git can't read (here a corrupt index) is never reported as backed up.
  fs.writeFileSync(path.join(repo, ".git", "index"), "not an index");
  assert.equal(status(pkgs).state, "git-unreadable");
  assert.equal(backupSummary(status(pkgs)), "Git could not read its state");
} finally {
  restoreGitConfig();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ok: package source backup status");
