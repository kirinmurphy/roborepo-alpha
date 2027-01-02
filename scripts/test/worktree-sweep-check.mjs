#!/usr/bin/env node
// The automatic sweep of a repo's worktrees (`cleanupWorktrees` without a named target): what it
// removes, clears, deletes, and keeps, what it says would free each kept worktree, and how it spends a
// time limit. Guards and landing proofs have their own cases in worktree-lifecycle-check.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { ageWorktrees } from "./lib/worktree-age.mjs";
import { addPlansStore } from "./lib/plan-store-fixture.mjs";
import { fakeManifest, makeFakeProvider } from "./fixtures/forge-fake-provider/index.mjs";
import { githubPullRequests } from "../../modules/forge/providers/github/pull-requests.mjs";
import { cleanupWorktrees, worktreeCleanupCommand } from "../cli/worktree-cleanup.mjs";
import { sweepOtherWorktrees } from "../../modules/delivery/other-worktrees.mjs";
import { worktreeFor } from "../../modules/delivery/merged-change.mjs";
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { withCleanupLock } from "../../modules/repositories/worktree-cleanup-lock.mjs";
import { RESERVED_PLANS_LOCK_REASON, linkedWorktrees, worktreeCheckedOutAt } from "../../modules/repositories/worktree-inventory.mjs";
import { readProofTimes, writeProofTimes } from "../../modules/repositories/landing-proof-times.mjs";
import { discardBlocker, previewWorktreeDiscard } from "../../modules/repositories/worktree-discard.mjs";
import { assessWorktreePreservation } from "../../modules/repositories/worktree-preservation.mjs";
import { removalLogPath, removeLandedBranch, removeWorktree } from "../../modules/repositories/worktree-removal.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-worktree-sweep-")));
const trees = path.join(root, "trees");
const restoreGitConfig = isolateGitConfig(root);
const HOUR = 60 * 60 * 1000;
// Git keeps whole seconds.
const LANDED_AT = Math.floor((Date.now() - 48 * HOUR) / 1000) * 1000;

const git = (cwd, ...args) => gitAt(LANDED_AT, cwd, ...args);

function gitAt(time, cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: new Date(time).toISOString() } });
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(file, content = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// A repo whose worktree folder is <trees>/<name>, from its plans config unless `store` is false.
// `sweep` runs the automatic sweep and `looks` counts how often it looked for dev servers.
function repository(name, { store = true, plans = {} } = {}) {
  const main = path.join(root, name);
  const folder = path.join(trees, name);
  const stateRoot = path.join(root, `${name}-state`);
  fs.mkdirSync(main);
  fs.mkdirSync(folder, { recursive: true });
  git(main, "init", "-q", "-b", "main");
  write(path.join(main, "seed.txt"), "seed\n");
  git(main, "add", "seed.txt");
  git(main, "commit", "-qm", "seed");
  const repo = {
    main, folder, stateRoot, looks: 0,
    storeRoot: store ? addPlansStore(main, { "plans-config.json": JSON.stringify({ worktreeRoot: trees }), ...plans }) : null,
    add(branch, target = path.join(folder, branch)) {
      git(main, "worktree", "add", "-q", "-b", branch, target);
      ageWorktrees(main, LANDED_AT);
      return target;
    },
    work(branch, target) {
      const worktree = repo.add(branch, target);
      write(path.join(worktree, `${branch.replaceAll("/", "-")}.txt`), `${branch}\n`);
      git(worktree, "add", ".");
      git(worktree, "commit", "-qm", branch);
      return worktree;
    },
    landed(branch, target) {
      const worktree = repo.work(branch, target);
      git(main, "merge", "-q", "--squash", branch);
      git(main, "commit", "-qm", `land ${branch}`);
      return worktree;
    },
    options: { cwd: main, stateRoot, callerPids: [], discover: async () => { repo.looks += 1; return { instances: [] }; } },
    sweep: (options = {}) => cleanupWorktrees({ ...repo.options, apply: true, ...options }),
    hasBranch: (branch) => git(main, "branch", "--list", branch) !== "",
    registered: () => linkedWorktrees(path.join(main, ".git")).map((item) => item.name).sort(),
  };
  return repo;
}

const byBranch = (rows, branch) => rows.find((row) => row.branch === branch && row.kind !== "folder");
const byFolder = (rows, name) => rows.find((row) => row.kind === "folder" && row.name === name);
// A clock that starts at the real time and moves `step` ms on every read.
function steppingClock(step) {
  let now = Date.now() - step;
  return () => (now += step);
}

async function leftoversAfterRemoval() {
  const repo = repository("leftovers");
  for (const [branch, leave] of [["marker", (worktree) => fs.mkdirSync(path.join(worktree, ".claude", ".cc-writes"), { recursive: true })], ["file", (worktree) => write(path.join(worktree, "late.log"), "late\n")]]) {
    const worktree = repo.landed(branch);
    const item = linkedWorktrees(path.join(repo.main, ".git")).find((entry) => entry.branch === branch);
    const proof = await assessWorktreePreservation(worktree, { branch });
    assert.equal(proof.state, "preserved", proof.reason);
    const result = await removeWorktree(repo.main, item, {
      kind: "automatic", stateRoot: repo.stateRoot, tip: proof.tip, worktreeRoot: repo.folder,
      baseEvidence: { ref: proof.baseRef, commit: proof.baseCommit },
      authority: { scope: "proof", fingerprint: proof.fingerprint, evidenceCommit: proof.evidenceCommit },
      // Another process writes into the folder right after Git deletes it.
      runGit: async (cwd, args, options) => {
        const done = await runGitProcess(cwd, args, options);
        if (args[0] === "worktree" && args[1] === "remove") leave(worktree);
        return done;
      },
    });
    assert.equal(result.ok, true, result.reason);
    assert.equal(repo.hasBranch(branch), false, "the branch is deleted either way");
    if (branch === "marker") {
      assert.equal(fs.existsSync(worktree), false, "a folder holding only empty folders is deleted");
      assert.deepEqual(result.leftoverPaths, []);
    } else {
      assert.equal(fs.readFileSync(path.join(worktree, "late.log"), "utf8"), "late\n", "a file is never deleted");
      assert.deepEqual(result.leftoverPaths, [path.join(worktree, "late.log")]);
    }
  }
}

async function emptyParents() {
  const repo = repository("parents");
  const inside = repo.landed("fix/one");
  const outside = repo.landed("outside", path.join(root, "parents-outside", "outside"));
  await repo.sweep();
  assert.equal(fs.existsSync(inside), false);
  assert.equal(fs.existsSync(path.join(repo.folder, "fix")), false, "no empty fix/ folder is left");
  assert.equal(fs.existsSync(repo.folder), true, "the worktree folder itself stays");
  const [named] = await cleanupWorktrees({ ...repo.options, remove: "outside", confirm: true, apply: true });
  assert.equal(named.action, "removed", named.reason);
  assert.equal(fs.existsSync(outside), false);
  assert.equal(fs.existsSync(path.dirname(outside)), true, "a parent outside the worktree folder is left alone");
}

async function dayAfterLanding() {
  const repo = repository("grace");
  const worktree = repo.landed("fresh");
  repo.landed("named");
  const early = () => LANDED_AT + 24 * HOUR - 1000;
  let row = byBranch(await repo.sweep({ clock: early }), "fresh");
  assert.deepEqual([row.action, row.reason], ["kept", "landed less than a day ago; its close command has not run"]);
  assert.equal(fs.existsSync(worktree), true);
  const [named] = await cleanupWorktrees({ ...repo.options, remove: "named", confirm: true, apply: true, clock: early });
  assert.equal(named.action, "removed", "a removal the caller names does not wait");
  row = byBranch(await repo.sweep({ clock: () => LANDED_AT + 24 * HOUR }), "fresh");
  assert.equal(row.action, "removed", row.reason);
  assert.equal(fs.existsSync(worktree), false);
}

// The landing proof counts a branch with no net change as landed at its fork, however new the branch is.
async function freshBranchWithoutNetChange() {
  const repo = repository("fresh");
  const started = repo.add("just-started");
  gitAt(Date.now(), started, "commit", "-q", "--allow-empty", "-m", "start a draft");
  const tried = repo.add("experiment");
  write(path.join(tried, "idea.txt"), "idea\n");
  gitAt(Date.now(), tried, "add", ".");
  gitAt(Date.now(), tried, "commit", "-qm", "idea");
  gitAt(Date.now(), tried, "revert", "--no-edit", "HEAD");
  const rows = await repo.sweep();
  for (const [branch, worktree] of [["just-started", started], ["experiment", tried]]) {
    assert.deepEqual([byBranch(rows, branch).action, byBranch(rows, branch).reason], ["kept", "its last commit is less than a day old"], branch);
    assert.equal(fs.existsSync(worktree), true);
    assert.equal(repo.hasBranch(branch), true);
  }
}

// With a merge commit in its history the base branch itself reads as landed; without one, as unused.
async function baseBranchWorktree() {
  for (const merged of [true, false]) {
    const repo = repository(`base-branch-${merged}`);
    if (merged) {
      repo.work("feature");
      git(repo.main, "merge", "-q", "--no-ff", "--no-edit", "feature");
    }
    git(repo.main, "update-ref", "refs/remotes/origin/main", "main");
    git(repo.main, "switch", "-q", "-c", "other");
    const worktree = path.join(repo.folder, "main");
    git(repo.main, "worktree", "add", "-q", worktree, "main");
    ageWorktrees(repo.main, LANDED_AT);
    const { rows, summary } = await sweepOtherWorktrees({ ...repo.options, baseRef: "refs/remotes/origin/main" });
    assert.equal(byBranch(rows, "main").action, "kept");
    assert.match(summary, /^ {4}main: the base branch is checked out there$/m, "no discard is suggested");
    assert.equal(fs.existsSync(worktree), true);
    assert.equal(repo.hasBranch("main"), true);
  }
}

// On a disk that ignores letter case, `Main` and `Feature` open the refs of `main` and `feature`.
async function branchNameCase() {
  const repo = repository("branch-case");
  repo.work("feature");
  git(repo.main, "merge", "-q", "--no-ff", "--no-edit", "feature");
  if (!fs.existsSync(path.join(repo.main, ".git", "refs", "heads", "MAIN"))) return;
  const tips = () => git(repo.main, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
  const before = tips();
  for (const name of ["Main", "Feature"]) git(repo.main, "worktree", "add", "-q", path.join(repo.folder, `typed-${name}`), name);
  // Its own worktree stays, so the branch is in use after the other one goes.
  git(repo.main, "worktree", "lock", path.join(repo.folder, "feature"));
  ageWorktrees(repo.main, LANDED_AT);
  const rows = await repo.sweep();
  assert.equal(byBranch(rows, "Main").reason, "the base branch is checked out there");
  assert.equal(byBranch(rows, "Feature").outcomes[0]?.step, "checkout-removed", "the sweep got as far as the branch");
  assert.equal(tips(), before, "no ref is deleted under another spelling");
}

async function newWorktreeOfLandedBranch() {
  const repo = repository("again");
  git(repo.main, "worktree", "remove", repo.landed("again"));
  const worktree = path.join(repo.folder, "again");
  git(repo.main, "worktree", "add", "-q", worktree, "again");
  const row = byBranch(await repo.sweep(), "again");
  assert.deepEqual([row.action, row.reason], ["kept", "created or switched less than a day ago"]);
  ageWorktrees(repo.main, LANDED_AT);
  assert.equal(byBranch(await repo.sweep(), "again").action, "removed");

  const holder = repo.add("holder");
  git(repo.main, "worktree", "remove", repo.landed("old-one"));
  gitAt(Date.now(), holder, "switch", "-q", "old-one");
  assert.equal(byBranch(await repo.sweep(), "old-one").reason, "created or switched less than a day ago", "switching an old worktree counts too");
}

async function serversOnlyBeforeRemoval() {
  const repo = repository("servers");
  repo.work("unlanded");
  repo.landed("waiting");
  await repo.sweep({ clock: () => LANDED_AT + HOUR });
  assert.equal(repo.looks, 0, "a sweep that removes nothing never looks for dev servers");
  const second = repo.landed("second");
  await repo.sweep();
  assert.equal(repo.looks, 3, "one look shared by the sweep, then one right before each of two removals");
  assert.equal(fs.existsSync(second), false);

  const busy = repo.landed("busy");
  const row = byBranch(await repo.sweep({ discover: async () => ({ instances: [{ process: { pid: 42 }, project: { projectRoot: busy } }] }) }), "busy");
  assert.deepEqual([row.action, row.reason], ["kept", "dev server running"]);
  const rows = await repo.sweep({ discover: async () => { throw new Error("discovery failed"); } });
  assert.deepEqual([byBranch(rows, "busy").action, byBranch(rows, "busy").reason], ["failed", "discovery failed"]);
  assert.equal(byBranch(rows, "unlanded").action, "kept", "one failure does not stop the other checks");
  assert.equal(fs.existsSync(busy), true);
}

async function timeLimit() {
  const repo = repository("budget");
  repo.work("older");
  await repo.sweep();
  const landed = repo.landed("newer");
  const lost = repo.work("lost");
  fs.rmSync(lost, { recursive: true });
  const marker = path.join(repo.folder, "marker-only");
  fs.mkdirSync(path.join(marker, ".claude", ".cc-writes"), { recursive: true });

  let rows = await repo.sweep({ budgetMs: 0 });
  assert.equal(byBranch(rows, "lost").action, "removed", "a missing registration is cleared with no time left");
  assert.equal(byFolder(rows, "marker-only").action, "removed", "so is an empty folder");
  assert.deepEqual(["older", "newer"].map((branch) => byBranch(rows, branch).action), ["not-checked", "not-checked"]);

  // One landing proof fits; the worktree never proven goes first, although Git lists `older` too.
  const looks = repo.looks;
  rows = await repo.sweep({ budgetMs: 2500, clock: steppingClock(1000) });
  assert.deepEqual(rows.filter((row) => !row.kind).map((row) => row.branch), ["newer", "older"], "the worktree proven longest ago goes first");
  assert.equal(byBranch(rows, "newer").state, "landed", "its landing was proven");
  assert.equal(byBranch(rows, "newer").action, "not-checked", "no removal starts once the time is spent");
  assert.equal(repo.looks, looks, "nor does the look for dev servers");
  assert.equal(fs.existsSync(landed), true);
  rows = await repo.sweep({ budgetMs: 10_000, clock: steppingClock(1) });
  assert.equal(rows.find((row) => !row.kind).branch, "older", "a proof that used up the limit does not hold up the others again");
  assert.equal(byBranch(rows, "newer").action, "removed");

  // Time runs out between taking the worktree from the queue and proving it, so it stays first in line.
  const before = readProofTimes(repo.stateRoot, repo.main);
  rows = await repo.sweep({ budgetMs: 1500, clock: steppingClock(1000) });
  assert.equal(byBranch(rows, "older").action, "not-checked");
  assert.deepEqual(readProofTimes(repo.stateRoot, repo.main), before);

  repo.work("third");
  const shown = await sweepOtherWorktrees({ ...repo.options, budgetMs: 0 });
  assert.match(shown.summary, /^2 not checked \(time limit\) —\n {4}run roborepo git worktrees cleanup to check them all$/);
}

async function lostRegistrations() {
  const repo = repository("lost");
  const gone = (branch, target) => { const worktree = repo.work(branch, target); fs.rmSync(worktree, { recursive: true }); return worktree; };
  gone("inside");
  gone("fix/nested");
  gone("app-made", path.join(repo.main, ".claude", "worktrees", "app-made"));
  gone("outside", path.join(root, "lost-outside"));
  git(repo.main, "worktree", "lock", repo.work("locked"));
  fs.rmSync(path.join(repo.folder, "locked"), { recursive: true });
  git(repo.main, "worktree", "add", "-q", "--detach", path.join(repo.folder, "detached"));
  fs.rmSync(path.join(repo.folder, "detached"), { recursive: true });

  const preview = await repo.sweep({ apply: false });
  assert.equal(byBranch(preview, "inside").eligible, true);
  assert.equal(repo.registered().length, 6, "a dry run clears nothing");
  const rows = await repo.sweep();
  assert.deepEqual(repo.registered(), ["detached", "locked", "lost-outside"]);
  for (const branch of ["inside", "fix/nested", "app-made", "outside", "locked"]) assert.equal(repo.hasBranch(branch), true, `${branch} keeps its branch`);
  assert.equal(byBranch(rows, "inside").unmergedCommits, 1, "the row counts commits only the branch holds");
  assert.match(byBranch(rows, "outside").reason, /outside any worktree folder/);
  assert.match(byBranch(rows, "locked").reason, /locked/);
  assert.match(rows.find((row) => row.name === "detached").reason, /no branch/);
  assert.equal(rows.some((row) => /ENOENT/.test(row.reason ?? "")), false);
  assert.ok(fs.readFileSync(removalLogPath(repo.stateRoot), "utf8").trim().split("\n").map((line) => JSON.parse(line)).every((entry) => entry.branchKept));
}

// An unfinished plan's worktree may still be restored under its registered name.
async function claimedRegistration() {
  const repo = repository("claimed", { plans: { "active/open.md": "---\nid: open0001\nworktree: claimed-tree\n---\n" } });
  for (const branch of ["claimed-tree", "unclaimed"]) fs.rmSync(repo.work(branch), { recursive: true });
  const rows = await repo.sweep();
  assert.equal(byBranch(rows, "claimed-tree").reason, "its folder is missing, and its plan is not closed");
  assert.deepEqual(repo.registered(), ["claimed-tree"]);
}

// Another session switches the worktree away and back while the sweep looks for servers.
async function switchedDuringSweep() {
  const repo = repository("switched");
  const worktree = repo.landed("quick");
  let looks = 0;
  const discover = async () => {
    looks += 1;
    if (looks === 2) for (const args of [["switch", "-q", "-c", "aside"], ["switch", "-q", "quick"]]) gitAt(Date.now(), worktree, ...args);
    return { instances: [] };
  };
  const row = byBranch(await repo.sweep({ discover }), "quick");
  assert.equal(looks, 2);
  assert.deepEqual([row.action, row.reason], ["kept", "created or switched less than a day ago"]);
  assert.equal(fs.existsSync(worktree), true);
}

async function reftableSwitch() {
  const main = path.join(root, "reftable");
  if (spawnSync("git", ["init", "-q", "-b", "main", "--ref-format=reftable", main]).status !== 0) return; // Git before 2.45.
  git(main, "commit", "-q", "--allow-empty", "-m", "seed");
  const worktree = path.join(root, "reftable-tree");
  git(main, "worktree", "add", "-q", "-b", "side", worktree);
  ageWorktrees(main, LANDED_AT);
  const at = () => worktreeCheckedOutAt(path.join(main, ".git"), "reftable-tree");
  assert.equal(at(), LANDED_AT);
  gitAt(LANDED_AT + HOUR, worktree, "switch", "-q", "-c", "other");
  assert.equal(at(), LANDED_AT + HOUR, "a switch is read from the reftable reflog");
}

async function proofTimesRetention() {
  const stateRoot = path.join(root, "proof-times-state");
  writeProofTimes(stateRoot, "/repo/quiet", { a: 1 });
  writeProofTimes(stateRoot, "/repo/busy", { b: 1 });
  const folder = path.join(stateRoot, "worktree-cleanup", "landing-proofs");
  const old = new Date(Date.now() - 40 * 24 * HOUR);
  for (const file of fs.readdirSync(folder)) fs.utimesSync(path.join(folder, file), old, old);
  writeProofTimes(stateRoot, "/repo/busy", { b: 2 });
  assert.deepEqual([readProofTimes(stateRoot, "/repo/quiet"), readProofTimes(stateRoot, "/repo/busy")], [{}, { b: 2 }], "rewriting one repo's file trims another's expired one");
}

// A folder this user cannot read is not a missing one.
async function unreadableFolder() {
  if (process.platform === "win32" || process.getuid() === 0) return;
  const repo = repository("unreadable");
  const worktree = repo.work("fix/hidden");
  write(path.join(worktree, "staged.txt"), "staged\n");
  git(worktree, "add", "staged.txt");
  const parent = path.join(repo.folder, "fix");
  fs.chmodSync(parent, 0o000);
  let rows;
  try { rows = await repo.sweep(); } finally { fs.chmodSync(parent, 0o755); }
  assert.deepEqual([byBranch(rows, "fix/hidden").action, byBranch(rows, "fix/hidden").reason], ["kept", "its folder could not be read"]);
  assert.match(git(worktree, "status", "--porcelain"), /^A {2}staged\.txt$/m, "the worktree and its index still work");

  // Moved into a folder the search cannot read, the worktree looks deleted.
  const closed = path.join(repo.folder, "closed");
  fs.mkdirSync(closed);
  fs.renameSync(worktree, path.join(closed, "hidden"));
  fs.chmodSync(closed, 0o000);
  try { rows = await repo.sweep(); } finally { fs.chmodSync(closed, 0o755); }
  assert.equal(byBranch(rows, "fix/hidden").reason, `its folder is missing, but it may have been moved: ${closed} could not be read`);
}

// A session wrote its marker again after the folder was deleted by hand.
async function hollowWorktree() {
  const repo = repository("hollow");
  for (const branch of ["marked", "locked"]) {
    const worktree = repo.work(branch);
    fs.rmSync(worktree, { recursive: true });
    fs.mkdirSync(path.join(worktree, ".claude", ".cc-writes"), { recursive: true });
  }
  git(repo.main, "worktree", "lock", path.join(repo.folder, "locked"));
  const preview = await repo.sweep({ apply: false });
  assert.deepEqual(preview.map((row) => [row.name, row.kind, row.eligible]).sort(), [["locked", "registration", false], ["marked", "registration", true]]);
  assert.equal(fs.existsSync(path.join(repo.folder, "marked")), true, "a dry run deletes nothing");
  const rows = await repo.sweep();
  assert.equal(byBranch(rows, "marked").action, "removed", byBranch(rows, "marked").reason);
  assert.equal(byBranch(rows, "locked").reason, "its folder holds no files, and it is locked");
  assert.equal(fs.existsSync(path.join(repo.folder, "marked")), false);
  assert.deepEqual(repo.registered(), ["locked"]);
  assert.equal(repo.hasBranch("marked"), true);
}

async function letterCase() {
  const repo = repository("letters");
  repo.add("lower", path.join(repo.folder, "fix", "lower"));
  if (!fs.existsSync(path.join(repo.folder, "FIX"))) return; // A case-sensitive disk.
  repo.add("upper", path.join(repo.folder, "Fix", "upper"));
  assert.deepEqual((await repo.sweep()).filter((row) => row.kind), [], "a registered worktree is not an unregistered folder");
}

// A registration keeps the case its path was typed with; a session and a server report the case on disk.
async function letterCaseGuards() {
  const repo = repository("letter-guards");
  fs.mkdirSync(path.join(repo.folder, "fix"));
  if (!fs.existsSync(path.join(repo.folder, "FIX"))) return; // A case-sensitive disk.
  repo.landed("mine", path.join(repo.folder, "Fix", "mine"));
  const onDisk = path.join(repo.folder, "fix", "mine");
  const nested = path.join(onDisk, "nested");
  fs.mkdirSync(nested);
  const keptReason = async (options) => {
    const row = byBranch(await repo.sweep(options), "mine");
    assert.equal(fs.existsSync(onDisk), true, "a worktree in use is never swept");
    return row.reason;
  };
  assert.equal(await keptReason({ currentPath: onDisk }), "current or main checkout");
  assert.equal(await keptReason({ currentPath: nested }), "current or main checkout");
  const server = { process: { pid: 1 }, project: { projectRoot: onDisk } };
  assert.equal(await keptReason({ discover: async () => ({ instances: [server] }) }), "dev server running");
  let looks = 0;
  assert.equal(await keptReason({ discover: async () => ({ instances: ++looks === 1 ? [] : [server] }) }), "dev server running", "one started during the sweep");
  assert.equal(byBranch(await repo.sweep(), "mine").action, "removed", "nothing else kept it");
}

async function missingPlansStore() {
  const repo = repository("no-plans");
  repo.landed("unplanned");
  fs.renameSync(repo.storeRoot, `${repo.storeRoot}-away`);
  assert.equal(byBranch(await repo.sweep(), "unplanned").reason, "plans store unreadable");
}

async function movedFolder() {
  await movedFolderCase("moved", "false");
  // The folder moves to another depth, which breaks a relative link.
  await movedFolderCase("moved-relative", "true");
}

async function movedFolderCase(name, relativePaths) {
  const repo = repository(name);
  git(repo.main, "config", "worktree.useRelativePaths", relativePaths);
  const worktree = repo.work("before");
  write(path.join(worktree, "staged.txt"), "staged\n");
  git(worktree, "add", "staged.txt");
  const target = path.join(repo.folder, "a", "b", "c", "d", "e", "after");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(worktree, target);
  const { rows, summary } = await sweepOtherWorktrees({ ...repo.options });
  assert.deepEqual(rows.map((row) => [row.kind, row.action]), [["registration", "kept"]]);
  assert.ok(summary.includes(`before: its folder was moved; to reconnect it, run git worktree repair ${target}`), summary);
  git(repo.main, "worktree", "repair", target);
  assert.match(git(target, "status", "--porcelain"), /^A {2}staged\.txt$/m, "the moved worktree keeps its index");
  assert.equal(byBranch(await repo.sweep(), "before").path, target, "the command the row gives reconnects it");
}

// A caller's base decides every count, and the step a row names has to work against it.
async function callersBase() {
  const repo = repository("base");
  repo.landed("lost");
  write(path.join(repo.landed("dirty"), "extra.md"), "extra\n");
  const baseRef = "refs/remotes/origin/main";
  git(repo.main, "update-ref", baseRef, "main");
  git(repo.main, "merge", "-q", "--no-edit", "lost");
  git(repo.main, "update-ref", baseRef, "main");
  git(repo.main, "reset", "-q", "--hard", "HEAD~3");
  fs.rmSync(path.join(repo.folder, "lost"), { recursive: true });
  const { rows, summary } = await sweepOtherWorktrees({ ...repo.options, baseRef });
  assert.equal(byBranch(rows, "lost").unmergedCommits, 0, "commits are counted against the caller's base");
  assert.doesNotMatch(summary, /not in main/);
  const { command } = byBranch(rows, "dirty").nextStep;
  assert.equal(command, `roborepo git worktrees discard-preview dirty --scope leftovers --base ${baseRef}`);
  const preview = runPrinted(repo, command);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
}

function runPrinted(repo, command) {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "../cli/main.mjs");
  return spawnSync(process.execPath, [cli, ...command.split(" ").slice(1)], { cwd: repo.main, encoding: "utf8", env: { ...process.env, ROBOREPO_STATE_ROOT: repo.stateRoot } });
}

async function nameThatIsAnotherBranch() {
  const repo = repository("swapped");
  const first = repo.add("first");
  const second = repo.add("second");
  git(second, "switch", "-q", "-c", "elsewhere");
  git(first, "switch", "-q", "second");
  const { rows } = await sweepOtherWorktrees({ ...repo.options });
  const preview = runPrinted(repo, rows.find((row) => row.name === "second").nextStep.command);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(JSON.parse(preview.stdout).target.path, second, "the printed command targets the worktree its row names");
}

async function cleanupCommandOutput() {
  const repo = repository("printed");
  fs.rmSync(repo.work("lost"), { recursive: true });
  const printed = [];
  const log = console.log;
  const cwd = process.cwd();
  process.chdir(repo.main);
  console.log = (line) => printed.push(line);
  try { await worktreeCleanupCommand([]); } finally { console.log = log; process.chdir(cwd); }
  assert.ok(printed.includes("lost: eligible (folder missing) — only its registration; branch lost holds 1 commit not in main"), printed.join("\n"));
}

async function unregisteredFolders() {
  const repo = repository("folders");
  repo.work("fix/registered");
  const marker = path.join(repo.folder, "old", ".claude", ".cc-writes");
  const nestedMarker = path.join(repo.folder, "fix", "old", ".claude", ".cc-writes");
  const appMarker = path.join(repo.main, ".claude", "worktrees", "app-old", ".claude", ".cc-writes");
  for (const folder of [marker, nestedMarker, appMarker]) fs.mkdirSync(folder, { recursive: true });
  write(path.join(repo.folder, "notes", "draft.md"), "draft\n");
  const other = repository("folders-other");
  other.add("theirs", path.join(repo.folder, "theirs"));
  const store = path.join(repo.folder, "store");
  git(repo.main, "worktree", "move", repo.storeRoot, store);

  assert.equal(byFolder(await repo.sweep({ apply: false }), "old").eligible, true);
  assert.equal(fs.existsSync(marker), true, "a dry run deletes nothing");
  const rows = await repo.sweep();
  assert.equal(fs.existsSync(path.join(repo.folder, "old")), false);
  assert.equal(fs.existsSync(path.join(repo.folder, "fix", "old")), false);
  assert.equal(fs.existsSync(path.join(repo.main, ".claude", "worktrees", "app-old")), false);
  assert.equal(fs.existsSync(path.join(repo.folder, "fix", "registered")), true);
  assert.equal(fs.existsSync(store), true);
  assert.equal(fs.readFileSync(path.join(repo.folder, "notes", "draft.md"), "utf8"), "draft\n");
  assert.equal(byFolder(rows, "theirs").reason, "holds a worktree of another repo or clone");
  assert.equal(other.registered().includes("theirs"), true);
  assert.deepEqual(byFolder(rows, "notes").remainingPaths, [path.join(repo.folder, "notes", "draft.md")]);
  assert.deepEqual(rows.filter((row) => row.kind === "folder").map((row) => row.name).sort(), ["app-old", path.join("fix", "old"), "notes", "old", "theirs"],
    "neither the plan store nor a parent of a registered worktree is reported");
}

async function namedNextSteps() {
  const plan = (id, worktree, next) => `---\nid: ${id}\nnext_action: ${next}\nworktree: ${worktree}\n---\n`;
  const repo = repository("steps", { plans: {
    "review/stuck.md": plan("stuck123", "stuck", "A post-merge check failed."),
    "active/building.md": plan("build123", "building", "Build it."),
    "review/forwarded.md": plan("forwd123", "forwarded", "Close it."),
    "active/started.md": plan("start123", "started", "Start it."),
    "active/early.md": plan("early123", "early", "Review it."),
    "archived/detached.md": plan("detch123", "detached", "None."),
    "archived/dropped.md": plan("dropd123", "dropped", "None."),
  } });
  repo.work("forwarded");
  git(repo.main, "merge", "-q", "--ff-only", "forwarded");
  repo.landed("stuck");
  repo.landed("early");
  repo.add("started");
  repo.work("building");
  repo.work("dropped");
  git(repo.work("detached"), "checkout", "-q", "--detach");
  repo.work("unlanded");
  repo.add("unused");
  write(path.join(repo.add("drafting"), "draft.md"), "draft\n");
  write(path.join(repo.landed("dirty"), "extra.md"), "extra\n");
  const { rows, summary, status } = await sweepOtherWorktrees({ ...repo.options });
  assert.equal(status, "ok");
  const command = (branch) => byBranch(rows, branch).nextStep?.command;
  const preview = "roborepo git worktrees discard-preview";
  assert.equal(command("stuck"), "/plan-close stuck123");
  assert.equal(command("forwarded"), "/plan-close forwd123", "every commit of a plan in review is in the base");
  assert.equal(command("started"), undefined);
  assert.equal(command("early"), "/plan-review early123", "an active plan cannot be closed yet");
  assert.equal(command("dropped"), `${preview} dropped --scope all --keep-branch`);
  assert.equal(rows.find((row) => row.name === "detached").nextStep, null, "a detached worktree has no branch to keep");
  assert.equal(command("unused"), `${preview} unused --scope all`);
  assert.equal(command("dirty"), `${preview} dirty --scope leftovers`);
  assert.equal(command("unlanded"), undefined);
  assert.equal(command("building"), undefined);
  for (const line of [
    "stuck: landed, waiting on /plan-close stuck123 (A post-merge check failed)",
    `dropped: archived plan, 1 commit not in main; to free it, run ${preview} dropped --scope all --keep-branch`,
    "started: open plan start123, nothing committed yet, or already merged",
    `unused: never used, or already merged; to free it, run ${preview} unused --scope all`,
    `drafting: no commits main lacks, but uncommitted files; to free it, run ${preview} drafting --scope all`,
  ]) assert.ok(summary.split("\n").some((shown) => shown.trim() === line), `${line}\nnot in\n${summary}`);
  assert.match(summary, /^kept 11 —/);
  assert.match(summary, /2 with work that has not landed: .*(building, unlanded|unlanded, building)/);
  assert.equal(repo.registered().length, 11, "nothing was removed");
  assert.equal(repo.looks, 0);
}

// A discard preview refuses these, so their rows say why instead of naming it.
async function discardWouldRefuse() {
  const gone = repository("refused-gone");
  const vanishing = path.join(gone.add("gone"), "late.log");
  write(vanishing, "late\n");
  const item = linkedWorktrees(path.join(gone.main, ".git")).find((entry) => entry.branch === "gone");
  const { lstatSync } = fs;
  fs.lstatSync = (file, ...rest) => { if (file === vanishing && fs.existsSync(file)) fs.unlinkSync(file); return lstatSync(file, ...rest); };
  try { assert.equal(await discardBlocker({ worktree: item, mainPath: gone.main, currentPath: gone.main }), null, "a file that went meanwhile is no refusal"); }
  finally { fs.lstatSync = lstatSync; }
  assert.equal(fs.existsSync(vanishing), false, "the file went during the read");
  if (process.platform !== "win32" && process.getuid() !== 0) {
    const closed = repository("refused-unreadable");
    const folder = path.join(closed.add("closed"), "data");
    fs.mkdirSync(folder);
    fs.chmodSync(folder, 0o000);
    let row;
    try { row = byBranch(await closed.sweep(), "closed"); } finally { fs.chmodSync(folder, 0o755); }
    assert.equal(row.nextStep, null, "a preview that cannot read the worktree is not suggested");
    assert.match(row.discardBlocker ?? row.reason, /EACCES/);
  }
  const repo = repository("refused", { plans: { "archived/dropped.md": "---\nid: dropd123\nworktree: dropped\n---\n" } });
  git(repo.add("nested"), "init", "-q", "inner");
  repo.add("plain");
  git(repo.main, "update-index", "--add", "--cacheinfo", `160000,${git(repo.main, "rev-parse", "HEAD")},vendor`);
  git(repo.main, "commit", "-qm", "add a submodule");
  repo.add("unused");
  repo.work("dropped");
  const { rows, summary } = await sweepOtherWorktrees({ ...repo.options });
  for (const [branch, why] of [["nested", "nested repo: inner"], ["unused", "submodule: vendor"], ["dropped", "submodule: vendor"]]) {
    const row = byBranch(rows, branch);
    assert.deepEqual([row.nextStep, row.discardBlocker], [null, why], branch);
    const item = linkedWorktrees(path.join(repo.main, ".git")).find((entry) => entry.branch === branch);
    const preview = await previewWorktreeDiscard({ mainPath: repo.main, repositoryId: repo.main, worktree: item, stateRoot: repo.stateRoot, scope: "all" });
    assert.equal(preview.reason, why, "the preview refuses for the reason the row gives");
    assert.ok(summary.split("\n").some((line) => line.startsWith(`    ${branch}: `) && line.endsWith(`; RoboRepo cannot discard it (${why})`)), summary);
  }
  assert.match(byBranch(rows, "plain").nextStep.command, /discard-preview plain --scope all$/);
  const unused = linkedWorktrees(path.join(repo.main, ".git")).find((entry) => entry.branch === "unused");
  assert.equal(await discardBlocker({ worktree: unused, mainPath: repo.main, timeoutMs: 0 }), null, "running out of time is not a refusal");
}

// A row never calls commits unused, unfinished, or missing from the base unless that was established.
async function honestReasons() {
  const repo = repository("reasons");
  repo.work("expired");
  git(repo.main, "reflog", "expire", "--expire=all", "refs/heads/expired");
  git(repo.main, "worktree", "add", "-q", "--detach", path.join(repo.folder, "detached"));
  repo.add("outside", path.join(root, "reasons-outside"));
  fs.mkdirSync(path.join(repo.add("marked"), ".claude", ".cc-writes"), { recursive: true });
  let { rows, summary } = await sweepOtherWorktrees({ ...repo.options });
  assert.equal(byBranch(rows, "expired").unmergedCommits, 1);
  assert.equal(byBranch(rows, "expired").nextStep, null, "no discard is suggested for commits the base lacks");
  assert.match(summary, /1 with work that has not landed: expired/);
  assert.match(summary, /^ {4}detached: .*detached/m, "a worktree that could not be judged is listed with its reason");
  assert.match(summary, /^ {4}reasons-outside: never used, or already merged$/m, "a worktree nothing here can free is still not called unfinished");
  assert.match(summary, /^ {4}marked: never used, or already merged; to free it/m, "an empty marker folder is not an uncommitted file");

  if (process.platform !== "win32") {
    const odd = repo.landed("odd");
    assert.equal(spawnSync("mkfifo", [path.join(odd, "pipe")]).status, 0);
    ({ rows, summary } = await sweepOtherWorktrees({ ...repo.options }));
    assert.match(summary, /odd: landed, but its local files could not be checked \(unsupported special file: pipe\)$/m);
    assert.equal(byBranch(rows, "odd").nextStep, null);
    fs.rmSync(path.join(odd, "pipe"));
  }
  repo.landed("filtered");
  git(repo.main, "config", "filter.lfs.clean", "cat");
  ({ rows, summary } = await sweepOtherWorktrees({ ...repo.options }));
  assert.match(summary, /filtered: .*unsupported Git driver configuration/);
  assert.equal(repo.hasBranch("filtered"), true);
}

// A provider whose branches have the pull requests in `byBranch`; a function there replaces the read.
function pullRequestHost(byBranch) {
  const reads = [];
  const unused = () => { throw new Error("unexpected call"); };
  const pullRequests = Object.fromEntries(Object.keys(githubPullRequests).map((method) => [method, unused]));
  const provider = makeFakeProvider({
    manifest: { ...fakeManifest, capabilities: [...fakeManifest.capabilities, "pull-requests"] },
    adapters: { pullRequests: { ...pullRequests, branchStatuses: async (_cwd, repo, branches) => {
      reads.push({ repo, branches });
      return typeof byBranch === "function" ? byBranch() : new Map(Object.entries(byBranch));
    } } },
  });
  return { reads, providers: [provider] };
}

// Runs with this stale interval, whatever the caller's environment sets.
async function withStaleDays(days, run) {
  const saved = process.env.ROBOREPO_WORKTREE_STALE_DAYS;
  process.env.ROBOREPO_WORKTREE_STALE_DAYS = String(days);
  try { return await run(); } finally {
    if (saved === undefined) delete process.env.ROBOREPO_WORKTREE_STALE_DAYS;
    else process.env.ROBOREPO_WORKTREE_STALE_DAYS = saved;
  }
}

const daysAgo = (days) => new Date(Date.now() - days * 24 * HOUR - HOUR).toISOString();

// Forgotten pull requests are named with their age and step; ones still moving are only counted.
async function idleAndClosedPullRequests() {
  const repo = repository("pull-requests", { plans: {
    "active/planned.md": "---\nid: plann123\nworktree: planned\n---\n",
    "archived/abandoned.md": "---\nid: aband123\nworktree: abandoned\n---\n",
  } });
  git(repo.main, "remote", "add", "origin", "https://forge.example.test/example/project.git");
  const old = Date.now() - 30 * 24 * HOUR;
  const commitOld = (branch, target) => gitAt(old, repo.work(branch, target), "commit", "-q", "--amend", "--no-edit");
  for (const branch of ["idle", "drafted", "moving", "dropped", "planned", "abandoned", "merged", "none"]) commitOld(branch);
  repo.work("unpushed"); // Its last commit is two days old, newer than anything the host knows of.
  commitOld("app", path.join(repo.main, ".claude", "worktrees", "app"));
  const url = (number) => `https://forge.example.test/example/project/pull/${number}`;
  const request = (number, state, updated, closedAt = null) => ({ number, url: url(number), state, updatedAt: daysAgo(updated), closedAt });
  const host = pullRequestHost({
    idle: request(1, "open", 17), drafted: request(2, "draft", 9), moving: request(3, "open", 6),
    dropped: request(4, "closed", 1, daysAgo(14)), planned: request(5, "closed", 0, daysAgo(0)), abandoned: request(9, "closed", 3, daysAgo(3)),
    merged: request(6, "merged", 20, daysAgo(20)), unpushed: request(7, "open", 20), app: request(8, "open", 8),
  });
  const { rows, summary } = await withStaleDays(7, () => sweepOtherWorktrees({ ...repo.options, providers: host.providers }));
  const shown = summary.split("\n").map((line) => line.trim());
  for (const line of [
    `idle: 1 commit not in main, pull request #1 idle for 17 days, merge or close it: ${url(1)}`,
    `drafted: 1 commit not in main, draft pull request #2 idle for 9 days, merge or close it: ${url(2)}`,
    "dropped: 1 commit not in main, pull request #4 closed without merging 14 days ago; to free it, run roborepo git worktrees discard-preview dropped --scope all --keep-branch",
    "planned: open plan plann123, 1 commit not in main, pull request #5 closed without merging today",
    // An archived plan's closed pull request keeps its commits, so the closed wrap-up drops the branch too.
    "abandoned: archived plan, 1 commit not in main, pull request #9 closed without merging 3 days ago; to free it, run roborepo delivery wrap-up --branch abandoned --closed",
    `app: 1 commit not in main, pull request #8 idle for 8 days, merge or close it: ${url(8)}`,
  ]) assert.ok(shown.includes(line), `${line}\nnot in\n${summary}`);
  assert.match(summary, /^ {4}4 with work that has not landed: /m);
  for (const branch of ["moving", "merged", "none", "unpushed"]) assert.equal(byBranch(rows, branch).pullRequest?.standing ?? null, null, branch);
  assert.doesNotMatch(summary, /left to the app|could not be read/);
  assert.equal(repo.registered().length, 10, "a closed or idle pull request removes nothing");
  assert.equal(host.reads.length, 1, "one read covers every branch");
  assert.equal(host.reads[0].repo, "forge.example.test/example/project");
}

// The closed wrap-up removes a branch's first checkout, so a branch checked out twice names it only on
// that checkout's row; the other keeps the preview that targets its own worktree.
async function closedBranchCheckedOutTwice() {
  const archived = (id, worktree) => `---\nid: ${id}\nworktree: ${worktree}\n---\n`;
  const repo = repository("closed-twice", { plans: { "archived/one.md": archived("twina123", "twin"), "archived/two.md": archived("twinb123", "twin-copy") } });
  git(repo.main, "remote", "add", "origin", "https://forge.example.test/example/project.git");
  repo.work("twin");
  git(repo.main, "worktree", "add", "-q", "--force", path.join(repo.folder, "twin-copy"), "twin");
  ageWorktrees(repo.main, LANDED_AT);
  const host = pullRequestHost({ twin: { number: 9, url: "https://forge.example.test/9", state: "closed", updatedAt: daysAgo(3), closedAt: daysAgo(3) } });
  const { rows } = await sweepOtherWorktrees({ ...repo.options, providers: host.providers });
  const first = worktreeFor(repo.main, { branch: "twin" }).name;
  const other = first === "twin" ? "twin-copy" : "twin";
  const command = (name) => rows.find((row) => row.name === name)?.nextStep?.command;
  assert.equal(command(first), "roborepo delivery wrap-up --branch twin --closed");
  assert.equal(command(other), `roborepo git worktrees discard-preview ${other} --scope all --keep-branch`);
}

async function pullRequestReads() {
  const repo = repository("pull-request-reads");
  git(repo.main, "remote", "add", "origin", "https://forge.example.test/example/project.git");
  repo.work("moving");
  gitAt(Date.now() - 30 * 24 * HOUR, path.join(repo.folder, "moving"), "commit", "-q", "--amend", "--no-edit");
  const host = pullRequestHost({ moving: { number: 3, url: "https://forge.example.test/3", state: "open", updatedAt: daysAgo(6), closedAt: null } });
  await sweepOtherWorktrees({ ...repo.options, providers: host.providers, budgetMs: 60_000 });
  assert.equal(host.reads.length, 0, "a sweep with a time limit never waits on the host");

  for (const [days, standing] of [[5, "idle"], [7, null]]) {
    const rows = await withStaleDays(days, () => repo.sweep({ providers: host.providers }));
    assert.equal(byBranch(rows, "moving").pullRequest.standing, standing, `the stale interval decides: ${days} days`);
  }

  const tidy = repository("pull-request-unneeded");
  git(tidy.main, "remote", "add", "origin", "https://forge.example.test/example/project.git");
  tidy.add("unused");
  const unasked = pullRequestHost({});
  await tidy.sweep({ providers: unasked.providers });
  assert.equal(unasked.reads.length, 0, "a sweep with no unlanded commits does not ask the host");

  const offline = pullRequestHost(() => { throw new Error("offline"); });
  const unread = await sweepOtherWorktrees({ ...repo.options, providers: offline.providers });
  assert.equal(unread.status, "ok", "a host that cannot be read does not stop the sweep");
  assert.match(unread.summary, /^ {4}pull requests could not be read, so idle and closed ones are not named$/m);
}

async function withoutWorktreeFolder() {
  const repo = repository("no-folder", { store: false });
  const ready = repo.landed("ready");
  repo.landed("spare", path.join(repo.main, ".claude", "worktrees", "spare"));
  const { summary, rows } = await sweepOtherWorktrees({ ...repo.options });
  assert.match(summary, /^would remove ready; kept 1 —\n {4}no worktree was removed: neither the plans config nor Home names this repo's worktree folder\n {4}1 the desktop app made, left to the app$/);
  assert.equal(byBranch(rows, "ready").action, "kept");
  assert.equal(fs.existsSync(ready), true);
}

// Naming a folder would not free either worktree, so neither row says it would.
async function folderWouldNotHelp() {
  const beside = repository("beside", { store: false });
  beside.landed("sibling", path.join(root, "beside-sibling"));
  const configured = repository("configured");
  configured.landed("elsewhere", path.join(root, "elsewhere", "elsewhere"));
  fs.rmdirSync(configured.folder);
  for (const [repo, name] of [[beside, "beside-sibling"], [configured, "elsewhere"]]) {
    const { summary } = await sweepOtherWorktrees({ ...repo.options });
    assert.equal(summary, `kept 1 —\n    ${name}: not in worktree folder`);
  }
}

async function branchesWithoutWorktree() {
  const repo = repository("branches");
  git(repo.main, "worktree", "remove", repo.landed("alone"));
  assert.equal((await sweepOtherWorktrees({ ...repo.options })).summary, "nothing to clean up");
  assert.equal(repo.hasBranch("alone"), true, "a delivery command's sweep leaves it");
  assert.equal(byBranch(await repo.sweep(), "alone").action, "removed");
  assert.equal(repo.hasBranch("alone"), false, "the cleanup command still deletes it");
}

// The default branch has no worktree here, and with a merge commit in its history it reads as landed.
async function defaultBranchWithoutWorktree() {
  const repo = repository("trunk", { store: false });
  repo.work("feature");
  git(repo.main, "merge", "-q", "--no-ff", "--no-edit", "feature");
  git(repo.main, "worktree", "remove", repo.landed("done"));
  git(repo.main, "branch", "-m", "main", "trunk");
  git(repo.main, "update-ref", "refs/remotes/origin/trunk", "trunk");
  git(repo.main, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  git(repo.main, "switch", "-q", "-c", "wip");
  const rows = await repo.sweep();
  assert.equal(byBranch(rows, "trunk"), undefined);
  assert.equal(repo.hasBranch("trunk"), true);
  assert.equal(byBranch(rows, "done").action, "removed", "a landed branch with no worktree still goes");
}

// A Git whose `origin/HEAD` lookup fails the way a timeout does, without exit code 1: the numbered one, or every one.
async function withFailedBaseLookup(failing, run) {
  const realGit = process.env.PATH.split(path.delimiter).map((folder) => path.join(folder, "git")).find((file) => fs.existsSync(file));
  const bin = fs.mkdtempSync(path.join(root, "bin-"));
  write(path.join(bin, "git"), `#!/bin/sh
case " $* " in *" symbolic-ref --quiet refs/remotes/origin/HEAD "*) echo x >> "${bin}/lookups"
  if [ ${failing} = every ] || [ $(wc -l < "${bin}/lookups") -eq ${failing} ]; then touch "${bin}/failed"; exit 124; fi;; esac
exec "${realGit}" "$@"
`);
  fs.chmodSync(path.join(bin, "git"), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try { await run(); } finally { process.env.PATH = saved; }
  assert.ok(fs.existsSync(path.join(bin, "failed")), "the lookup failed");
}

// `main` holds everything `trunk` has, so guessing `main` as the base would prove `trunk` landed.
async function failedBaseLookup() {
  if (process.platform === "win32") return; // Needs a POSIX executable fixture.
  for (const [checkedOut, failing] of [[false, 1], [false, "every"], [true, 1], [true, 2], [true, "every"]]) {
    const repo = repository(`lookup-${checkedOut}-${failing}`);
    const feature = repo.work("feature");
    git(repo.main, "merge", "-q", "--no-ff", "--no-edit", "feature");
    git(repo.main, "worktree", "remove", feature);
    git(repo.main, "branch", "trunk", "HEAD~1");
    git(repo.main, "branch", "-f", "trunk", "main");
    git(repo.main, "update-ref", "refs/remotes/origin/trunk", "trunk");
    git(repo.main, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    if (checkedOut) {
      git(repo.main, "worktree", "add", "-q", path.join(repo.folder, "trunk"), "trunk");
      ageWorktrees(repo.main, LANDED_AT);
    }
    await withFailedBaseLookup(failing, () => repo.sweep());
    assert.equal(repo.hasBranch("trunk"), true, `an unknown default branch is never deleted (${checkedOut ? "its worktree" : "no worktree"})`);
    assert.equal(repo.registered().includes("trunk"), checkedOut, "nor is its worktree");
  }
}

// HEAD is detached during both, so only the paused operation says the branch is in use.
async function pausedBranchInUse() {
  for (const operation of ["rebase", "bisect"]) for (const primary of [false, true]) {
    const label = `${operation} in the ${primary ? "primary checkout" : "worktree"}`;
    const repo = repository(`${operation}-${primary}`);
    git(repo.main, "worktree", "remove", repo.landed("paused"));
    const worktree = primary ? repo.main : path.join(repo.folder, "paused");
    if (primary) git(repo.main, "switch", "-q", "paused");
    else {
      git(repo.main, "worktree", "add", "-q", worktree, "paused");
      git(repo.main, "worktree", "lock", worktree);
    }
    if (operation === "bisect") {
      git(worktree, "bisect", "start");
      git(worktree, "checkout", "-q", "--detach");
    } else git(worktree, "-c", "sequence.editor=echo break >", "rebase", "-q", "-i", "HEAD~1");
    assert.notEqual(spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: worktree }).status, 0, `${label}: HEAD is detached`);
    const tip = git(repo.main, "rev-parse", "refs/heads/paused");
    assert.equal(byBranch(await repo.sweep(), "paused"), undefined, `${label}: not offered`);
    assert.equal((await removeLandedBranch(repo.main, "paused", { stateRoot: repo.stateRoot, tip })).ok, false, `${label}: refused at deletion too`);
    assert.equal(repo.hasBranch("paused"), true, `${label}: kept`);
  }
}

// `git rebase --update-refs` moves the lower branches of a stack only when it finishes.
async function stackedBranchesInUse() {
  for (const place of ["primary checkout", "worktree", "plans worktree"]) {
    const repo = repository(`stack-${place.replace(" ", "-")}`);
    git(repo.main, "worktree", "remove", repo.landed("part1"));
    git(repo.main, "branch", "part2", "part1");
    const worktree = place === "primary checkout" ? repo.main : path.join(repo.folder, "part2");
    if (worktree === repo.main) git(repo.main, "switch", "-q", "part2");
    else {
      git(repo.main, "worktree", "add", "-q", worktree, "part2");
      git(repo.main, "worktree", "lock", ...(place === "plans worktree" ? ["--reason", RESERVED_PLANS_LOCK_REASON] : []), worktree);
    }
    write(path.join(worktree, "part2.txt"), "part2\n");
    git(worktree, "add", "part2.txt");
    git(worktree, "commit", "-qm", "part2");
    git(worktree, "-c", "sequence.editor=echo break >>", "rebase", "-q", "-i", "--update-refs", "HEAD~2");
    assert.equal(byBranch(await repo.sweep(), "part1"), undefined, `${place}: a branch the rebase will move is not offered`);
    git(worktree, "rebase", "--continue");
    assert.equal(repo.hasBranch("part1"), true, `${place}: the rebase finishes with its branches`);
  }
}

// A bisect left open does not hide the rebase started after it, nor the other way round.
async function rebaseDuringBisect() {
  const repo = repository("rebase-in-bisect");
  for (const branch of ["bisected", "rebased"]) git(repo.main, "worktree", "remove", repo.landed(branch));
  git(repo.main, "switch", "-q", "bisected");
  git(repo.main, "bisect", "start");
  git(repo.main, "switch", "-q", "rebased");
  git(repo.main, "-c", "sequence.editor=echo break >", "rebase", "-q", "-i", "HEAD~1");
  await repo.sweep();
  assert.deepEqual([repo.hasBranch("bisected"), repo.hasBranch("rebased")], [true, true]);
}

async function typedBranchInUse() {
  const repo = repository("typed-branch");
  git(repo.main, "worktree", "remove", repo.landed("feature"));
  if (!fs.existsSync(path.join(repo.main, ".git", "refs", "heads", "FEATURE"))) return; // A case-sensitive disk.
  const worktree = path.join(repo.folder, "typed");
  git(repo.main, "worktree", "add", "-q", worktree, "Feature");
  git(repo.main, "worktree", "lock", worktree);
  assert.equal(byBranch(await repo.sweep(), "feature"), undefined, "a branch in use is not offered for deletion");
  assert.equal(repo.hasBranch("feature"), true);
}

async function skippedSweeps() {
  const repo = repository("skipped");
  const worktree = repo.landed("ready");
  const held = await withCleanupLock(repo.stateRoot, () => sweepOtherWorktrees({ ...repo.options }), { repositoryPath: repo.main });
  assert.deepEqual([held.result.status, held.result.summary], ["skipped", "not checked: cleanup already running"]);
  assert.equal((await sweepOtherWorktrees({ ...repo.options, cwd: root })).status, "skipped", "an error becomes a skipped result");
  if (process.platform !== "win32" && process.getuid() !== 0) {
    const admin = path.join(repo.main, ".git", "worktrees");
    fs.chmodSync(admin, 0o555);
    try {
      const blocked = await sweepOtherWorktrees({ ...repo.options });
      assert.equal(blocked.status, "skipped");
      assert.ok(blocked.summary.includes(`cannot write ${admin}`), blocked.summary);
    } finally { fs.chmodSync(admin, 0o755); }
  }
  assert.equal(fs.existsSync(worktree), true, "a skipped sweep changes nothing");
  assert.equal((await sweepOtherWorktrees({ ...repo.options, apply: false })).summary, "would remove ready");
  assert.equal((await sweepOtherWorktrees({ ...repo.options })).summary, "removed ready");
  assert.equal(fs.existsSync(worktree), false);
}

const CASES = [
  leftoversAfterRemoval, emptyParents, dayAfterLanding, freshBranchWithoutNetChange, baseBranchWorktree, branchNameCase, newWorktreeOfLandedBranch, serversOnlyBeforeRemoval, timeLimit, lostRegistrations,
  claimedRegistration, switchedDuringSweep, reftableSwitch, proofTimesRetention, unreadableFolder, hollowWorktree, letterCase, letterCaseGuards, missingPlansStore, movedFolder, callersBase, nameThatIsAnotherBranch, cleanupCommandOutput,  unregisteredFolders, namedNextSteps, discardWouldRefuse, honestReasons, idleAndClosedPullRequests, closedBranchCheckedOutTwice, pullRequestReads, withoutWorktreeFolder, folderWouldNotHelp, branchesWithoutWorktree, defaultBranchWithoutWorktree, failedBaseLookup, pausedBranchInUse, stackedBranchesInUse, rebaseDuringBisect, typedBranchInUse, skippedSweeps,
];

try {
  // One at a time: a case's blocking setup would stall another case's Git call in flight, which then
  // comes back with empty output.
  for (const run of CASES) {
    try {
      await run();
      console.log(`ok: ${run.name}`);
    } catch (error) {
      console.error(`FAIL: ${run.name}\n${error.stack}`);
      process.exitCode = 1;
    }
  }
} finally {
  restoreGitConfig();
  fs.rmSync(root, { recursive: true, force: true });
}
