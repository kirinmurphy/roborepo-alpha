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
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { isAppManagedWorktreePath, isAppSpareWorktree } from "../../modules/repositories/worktree-spare.mjs";
import { loadRegistry } from "../../modules/repositories/registry.mjs";
import { rootId } from "../../modules/repositories/identity.mjs";
import { recordRepositoryDiscovery } from "../cli/repositories.mjs";
import { collectKnownWorktrees } from "../cli/worktree-observations.mjs";
import { addPlansStore } from "./lib/plan-store-fixture.mjs";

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
  const noProcesses = async () => [];
  const spare = (dir, options = {}) => isAppSpareWorktree(inventory(dir), { workingFolders: noProcesses, ...options });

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
  const inFolder = async () => [path.join(fs.realpathSync(parked), "build")];
  assert.equal(await spare(parked, { workingFolders: inFolder }), false, "a process working in the folder, listening or not, keeps it shown");
  const unknown = async () => null;
  assert.equal(await spare(parked, { workingFolders: unknown }), false, "when processes cannot be listed, the worktree is shown");
  const sibling = async () => [`${fs.realpathSync(parked)}-other`];
  assert.equal(await spare(parked, { workingFolders: sibling }), true, "a process in a folder that only shares the name prefix does not count");

  // Ignored here so Git status stays clean and only the submodule rule can hide the worktree.
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), ".gitmodules\n");
  fs.writeFileSync(path.join(parked, ".gitmodules"), "");
  assert.equal(await spare(parked), false, "a worktree with submodules is shown, since submodule edits are not visible");
  fs.rmSync(path.join(parked, ".gitmodules"));
  assert.equal(await spare(parked), true);
  const deniedStat = { statSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
  assert.equal(await spare(parked, { fsApi: deniedStat }), false, "a .gitmodules check that cannot read the folder counts as a submodule");
  const failedIndex = (cwd, args, options) => (args[0] === "ls-files" ? { ok: false, stdout: "" } : runGitProcess(cwd, args, options));
  assert.equal(await spare(parked, { runGit: failedIndex }), false, "an index that cannot be read counts as a submodule");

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

  // A submodule entry committed without a `.gitmodules` file still counts as a submodule.
  {
    const linked = path.join(root, "gitlink");
    fs.mkdirSync(linked);
    git(linked, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(linked, "a.txt"), "a\n");
    git(linked, "add", ".");
    git(linked, "commit", "-qm", "first");
    git(linked, "update-index", "--add", "--cacheinfo", `160000,${git(linked, "rev-parse", "HEAD")},vendor/lib`);
    git(linked, "commit", "-qm", "add gitlink");
    const dir = path.join(linked, ".claude", "worktrees", "linked");
    git(linked, "worktree", "add", "-q", "--detach", dir);
    const item = linkedWorktrees(path.join(linked, ".git")).find((entry) => entry.path === fs.realpathSync(dir));
    assert.equal(fs.existsSync(path.join(dir, ".gitmodules")), false);
    assert.equal(await isAppSpareWorktree(item, { workingFolders: noProcesses }), false, "a gitlink in the index keeps the worktree shown");
  }

  // The Runtime survey marks a spare, unless an open plan names it: the plan's row needs it.
  {
    const survey = path.join(root, "survey");
    fs.mkdirSync(survey);
    git(survey, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(survey, "a.txt"), "a\n");
    git(survey, "add", ".");
    git(survey, "commit", "-qm", "first");
    const surveyMain = fs.realpathSync(survey);
    git(survey, "worktree", "add", "-q", "--detach", path.join(survey, ".claude", "worktrees", "kept-spare"));
    const stateRoot = path.join(root, "survey-state");
    const repositoryId = "git:example.com/test/survey";
    recordRepositoryDiscovery({
      repositoryId, kind: "git", displayName: "survey", source: "developer-runtime", evidence: "git-remote",
      confidence: "high", localRoot: rootId(surveyMain), localRootKind: "clone", localRootPath: surveyMain, stateRoot,
    });
    let listed = 0;
    const observe = async () => (await collectKnownWorktrees(loadRegistry({ stateRoot }), {
      stateRoot, settings: {}, listWorkingFolders: async () => { listed += 1; return []; },
    })).worktrees.get(repositoryId).find((item) => item.name === "kept-spare");
    assert.equal((await observe()).spare, true, "an unclaimed spare is marked");
    assert.equal(listed, 1, "processes are listed once per survey");
    addPlansStore(survey, { "active/story.md": "---\nid: story1\nworktree: kept-spare\n---\n" });
    assert.notEqual((await observe()).spare, true, "a spare an open plan names keeps its row");
  }
} finally {
  restoreGitConfig();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("worktree-spare-check: ok");
