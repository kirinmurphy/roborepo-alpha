#!/usr/bin/env node
// A desktop app's spare worktree (detached, clean, on the default branch, under .claude/worktrees/)
// is recognized, and anything that could be work makes it an ordinary worktree again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { linkedWorktrees } from "../../modules/repositories/worktree-inventory.mjs";
import { isAppManagedWorktreePath, isAppSpareWorktree } from "../../modules/repositories/worktree-spare.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-worktree-spare-")));
const restoreGitConfig = isolateGitConfig(root);

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

try {
  const main = path.join(root, "repo");
  fs.mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(main, ".gitignore"), "build/\n");
  fs.writeFileSync(path.join(main, "a.txt"), "a\n");
  git(main, "add", ".");
  git(main, "commit", "-qm", "first");

  const appFolder = path.join(main, ".claude", "worktrees");
  const add = (name, ...args) => {
    const dir = path.join(appFolder, name);
    git(main, "worktree", "add", "-q", ...args, dir);
    return dir;
  };
  const inventory = (dir) => linkedWorktrees(path.join(main, ".git")).find((item) => item.path === fs.realpathSync(dir));
  const spare = (dir, options) => isAppSpareWorktree(inventory(dir), options);

  assert.equal(isAppManagedWorktreePath(path.join(appFolder, "x")), true);
  assert.equal(isAppManagedWorktreePath(path.join(root, "elsewhere", "x")), false);

  const parked = add("parked", "--detach");
  assert.equal(await spare(parked), true, "a clean detached worktree on main is a spare");

  // Main moving ahead keeps an older parked commit a spare: it is still in main's history.
  fs.writeFileSync(path.join(main, "b.txt"), "b\n");
  git(main, "add", "b.txt");
  git(main, "commit", "-qm", "second");
  assert.equal(await spare(parked), true, "a spare parked on an older main commit is still a spare");

  fs.mkdirSync(path.join(parked, "build"));
  fs.writeFileSync(path.join(parked, "build", "out.js"), "x\n");
  assert.equal(await spare(parked), true, "ignored build output is not work");

  assert.equal(await spare(parked, { running: true }), false, "a running worktree is shown");

  fs.writeFileSync(path.join(parked, "note.txt"), "draft\n");
  assert.equal(await spare(parked), false, "an untracked file is work");
  fs.rmSync(path.join(parked, "note.txt"));
  fs.writeFileSync(path.join(parked, "a.txt"), "edited\n");
  assert.equal(await spare(parked), false, "an uncommitted edit is work");
  git(parked, "commit", "-qam", "detached work");
  assert.equal(await spare(parked), false, "a commit that is not on main is work");

  const branched = add("branched", "-b", "claude/session");
  assert.equal(await spare(branched), false, "a worktree on a branch belongs to a session");

  const outside = path.join(root, "outside");
  git(main, "worktree", "add", "-q", "--detach", outside);
  assert.equal(await spare(outside), false, "a detached worktree outside the app's folder is shown");
} finally {
  restoreGitConfig();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("worktree-spare-check: ok");
