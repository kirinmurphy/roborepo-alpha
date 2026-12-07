// `roborepo delivery wrap-up` against real Git fixtures: a bare origin, a primary checkout on main,
// and a linked worktree whose branch a pull request merged. The Git host is a fake pull-request
// adapter backed by the bare origin, and server discovery is stubbed, so each scenario asserts what a
// user would see afterwards: which worktrees, branches, and files remain, and what the report says.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPlanFixture, planDoc } from "./lib/plan-git-fixture.mjs";

const fixture = createPlanFixture("roborepo-wrap-up-");
const { tmp, git, tryGit } = fixture;
const stateRoot = path.join(tmp, "home", ".roborepo");
process.env.ROBOREPO_STATE_ROOT = stateRoot;
const { wrapUp, formatWrapUp } = await import("../../modules/delivery/wrap-up.mjs");
const { retryBranchRetirement } = await import("../../modules/repositories/worktree-removal.mjs");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

try {
  // Branch mode, squash merge, clean worktree.
  let scene = mergedScene("squash");
  let report = await run(scene);
  assertSteps(report, { target: "ok", "update-main": "ok", "merge-evidence": "ok", landing: "ok", ci: "ok", "post-merge": "skipped", servers: "skipped", "remote-branch": "ok", cleanup: "ok" });
  assert.equal(report.safeToArchive, true);
  assert.equal(git(scene.root, "rev-parse", "main"), scene.merge, "main was fast-forwarded to the squash commit");
  assertGone(scene);
  assert.match(formatWrapUp(report), /→ Safe to archive this session$/);
  console.log("✓ A squash-merged branch: main updated, worktree, local branch, and remote branch removed, safe to archive.");

  // A rerun reports the mutating steps skipped and changes nothing.
  report = await run(scene);
  assertSteps(report, { landing: "skipped", servers: "skipped", "remote-branch": "skipped", cleanup: "skipped" });
  assert.equal(report.safeToArchive, true);
  console.log("✓ A rerun after a finished wrap-up reports each mutating step skipped.");

  // A local commit after the pull request's head.
  scene = mergedScene("late");
  fixture.commit(scene.worktree.path, "Late work", { "late.txt": "late\n" });
  report = await run(scene);
  assertSteps(report, { "merge-evidence": "refused" });
  assert.match(step(report, "merge-evidence").summary, /commits made after the pull request's head .*Late work/);
  assertKept(scene);
  console.log("✓ A local commit made after the pull request's head is named, and everything is kept.");

  // A local branch behind the pull request's head (the host updated it, the worktree never pulled)
  // has nothing the merge lacks and is wrapped up; pending legacy recovery copies are named.
  scene = mergedScene("behind", { beforeMerge: (s) => {
    const updater = path.join(tmp, "updater-behind");
    git(tmp, "clone", "--quiet", "--branch", s.branch, s.origin, updater);
    s.head = fixture.commit(updater, "Applied suggestion", { "suggested.txt": "yes\n" });
    git(updater, "push", "--quiet", "origin", `HEAD:${s.branch}`);
  } });
  git(scene.root, "update-ref", "refs/roborepo/abandoned/old-work", git(scene.root, "rev-parse", "main"));
  report = await run(scene);
  assertSteps(report, { "merge-evidence": "ok", landing: "ok", "remote-branch": "ok", cleanup: "ok" });
  assert.match(step(report, "cleanup").summary, /1 legacy recovery copy is pending review: roborepo git worktrees legacy-recovery/);
  assert.equal(step(report, "cleanup").evidence.legacyRecoveryPending, 1);
  assertGone(scene);
  console.log("✓ A local branch behind the merged head is wrapped up, and a pending legacy recovery copy is named.");

  // A worktree an unfinished plan names.
  scene = mergedScene("owned", { store: true });
  const storeRoot = fixture.storePath(scene.root);
  write(path.join(storeRoot, "plans/active/owned.md"), planDoc({ id: "own12345", worktree: scene.worktree.name }));
  git(storeRoot, "add", "plans/active/owned.md");
  git(storeRoot, "commit", "--quiet", "-m", "active plan");
  report = await run(scene);
  assertSteps(report, { target: "refused" });
  assert.match(step(report, "target").summary, /\/plan-close own12345/);
  assert.notEqual(git(scene.root, "rev-parse", "main"), scene.merge, "main was not touched");
  assertKept(scene);
  console.log("✓ A worktree an unfinished plan owns is refused, naming /plan-close and the plan; nothing changed.");

  // Untracked leftovers are moved to scratch, keeping relative paths, and the worktree is removed.
  // An earlier wrap-up's leftovers under the same worktree name are never overwritten.
  scene = mergedScene("leftovers");
  write(path.join(scene.worktree.path, "notes/draft.md"), "draft\n");
  write(path.join(scene.worktree.path, ".claude/settings.local.json"), "{}\n");
  fs.symlinkSync("notes/draft.md", path.join(scene.worktree.path, "link-to-draft"));
  const earlier = path.join(stateRoot, "scratch", `wrapup-${scene.worktree.name}`, "other-repo-earlier");
  write(path.join(earlier, ".claude/settings.local.json"), "earlier\n");
  report = await run(scene);
  assertSteps(report, { cleanup: "ok" });
  assert.equal(fs.readFileSync(path.join(earlier, ".claude/settings.local.json"), "utf8"), "earlier\n", "earlier leftovers are kept");
  const folder = step(report, "cleanup").evidence.leftovers.folder;
  assert.equal(path.dirname(folder), path.dirname(earlier), "each run has its own subfolder");
  assert.equal(fs.readFileSync(path.join(folder, "notes/draft.md"), "utf8"), "draft\n");
  assert.equal(fs.readFileSync(path.join(folder, ".claude/settings.local.json"), "utf8"), "{}\n");
  assert.equal(fs.readlinkSync(path.join(folder, "link-to-draft")), "notes/draft.md", "a symlink moves as itself");
  assert.match(step(report, "cleanup").summary, /moved 3 untracked leftovers/);
  assertGone(scene);
  console.log("✓ Untracked leftovers moved to the scratch folder with their relative paths; the worktree was removed.");

  // A tracked edit left in the worktree keeps it.
  scene = mergedScene("tracked");
  fs.appendFileSync(path.join(scene.worktree.path, "feature.txt"), "uncommitted\n");
  report = await run(scene);
  assertSteps(report, { cleanup: "refused" });
  assert.match(step(report, "cleanup").summary, /tracked changes never reached main: feature\.txt/);
  assert.ok(fs.existsSync(scene.worktree.path));
  assert.equal(report.safeToArchive, false);
  console.log("✓ A tracked edit keeps the worktree and names the path.");

  // The remote branch is already gone.
  scene = mergedScene("remote-gone");
  git(scene.origin, "branch", "-D", scene.branch);
  report = await run(scene);
  assertSteps(report, { "remote-branch": "skipped", cleanup: "ok" });
  assert.equal(report.safeToArchive, true);
  // The fetch does not prune, so the stale tracking ref must not make a rerun refuse.
  assert.notEqual(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${scene.branch}`).status, 0, "the stale tracking ref is removed");
  report = await run(scene);
  assertSteps(report, { "remote-branch": "skipped", cleanup: "skipped" });
  assert.equal(report.safeToArchive, true);
  console.log("✓ A remote branch the host already deleted is skipped, and a rerun is still safe to archive.");

  // Work pushed to the remote branch after the merge is kept: it is in neither the local tip, the
  // merged head, nor main.
  scene = mergedScene("pushed-after");
  const pusher = path.join(tmp, "pusher-pushed-after");
  git(tmp, "clone", "--quiet", "--branch", scene.branch, scene.origin, pusher);
  fixture.commit(pusher, "Pushed after merge", { "after.txt": "after\n" });
  git(pusher, "push", "--quiet", "origin", `HEAD:${scene.branch}`);
  const pushed = git(pusher, "rev-parse", "HEAD");
  report = await run(scene);
  assertSteps(report, { "remote-branch": "refused", cleanup: "ok" });
  assert.match(step(report, "remote-branch").summary, /which is not in main; it was kept/);
  assert.equal(git(scene.origin, "rev-parse", `refs/heads/${scene.branch}`), pushed, "the remote branch still holds the pushed work");
  assert.equal(report.safeToArchive, false);
  console.log("✓ A remote branch holding work pushed after the merge is kept and reported.");

  // The host refuses the deletion: that row fails, every earlier row stays in the report, and
  // cleanup still runs.
  scene = mergedScene("host-refuses", { postMerge: { schemaVersion: 1, commands: [{ name: "Passes", argv: [process.execPath, "-e", ""] }] } });
  report = await run(scene, { deleteError: new Error("Cannot delete this protected branch") });
  assertSteps(report, { "post-merge": "ok", "remote-branch": "failed", cleanup: "ok" });
  assert.match(step(report, "remote-branch").summary, /refused to delete .*Cannot delete this protected branch/);
  assert.equal(report.safeToArchive, false);
  assert.equal(fs.existsSync(scene.worktree.path), false, "the worktree was still removed");
  console.log("✓ A host that refuses the branch deletion fails only that row; the report is kept and cleanup still runs.");

  // A host that cannot be reached for the merged pull request refuses before anything changes.
  scene = mergedScene("host-down");
  report = await run(scene, { findError: new Error("GitHub could not be reached") });
  assertSteps(report, { "merge-evidence": "refused", cleanup: "not-run" });
  assert.match(step(report, "merge-evidence").summary, /could not be asked .*GitHub could not be reached/);
  assertKept(scene);
  console.log("✓ An unreachable host refuses the merge-evidence step and keeps everything.");

  // CI that cannot be read from the host refuses before anything is removed.
  scene = mergedScene("ci-unreadable");
  report = await run(scene, { runsError: new Error("GitHub could not be reached") });
  assertSteps(report, { ci: "refused", cleanup: "not-run" });
  assert.match(step(report, "ci").summary, /could not be read from the Git host: GitHub could not be reached/);
  assertKept(scene);
  console.log("✓ CI that cannot be read refuses the ci step and keeps everything.");

  // A merged head this repo never fetched (the host deleted the branch first) cannot be compared
  // with the local branch, so the merge evidence is refused.
  scene = mergedScene("head-unfetched");
  report = await run(scene, { prHead: "0123456789abcdef0123456789abcdef01234567" });
  assertSteps(report, { "merge-evidence": "refused", cleanup: "not-run" });
  assert.match(step(report, "merge-evidence").summary, /is not in this repo .*compare them on the host/);
  assertKept(scene);
  console.log("✓ A merged head missing from this repo refuses the merge evidence and keeps everything.");

  // A dev server that does not stop keeps the remote branch, worktree, and local branch.
  scene = mergedScene("server-running");
  report = await run(scene, { stop: async () => ({ ok: false, supported: true, warnings: [], servers: [{ pid: 4242, ports: [3000], result: "still-running" }] }) });
  assertSteps(report, { servers: "refused", "remote-branch": "not-run", cleanup: "not-run" });
  assert.match(step(report, "servers").summary, /a server did not stop \(pid 4242\)/);
  assertKept(scene);
  console.log("✓ A dev server that keeps running stops the wrap-up before anything is removed.");

  // Branch mode never targets the base branch.
  scene = mergedScene("base-target");
  report = await wrapUp({ cwd: scene.root, branch: "main", deps: { forge: async () => null, stateRoot } });
  assertSteps(report, { target: "refused", "update-main": "not-run" });
  assert.match(step(report, "target").summary, /main is the remote's default branch/);
  // --base naming another branch does not make the default branch a target.
  report = await wrapUp({ cwd: scene.root, branch: "main", base: "release", deps: { forge: async () => null, stateRoot } });
  assertSteps(report, { target: "refused" });
  assert.match(step(report, "target").summary, /main is the remote's default branch/);
  // A branch checked out in the primary checkout is refused rather than reported as having no worktree.
  git(scene.root, "switch", "--quiet", "-c", scene.branch.replace("feature/", "primary-"));
  report = await wrapUp({ cwd: scene.root, branch: scene.branch.replace("feature/", "primary-"), deps: { forge: async () => null, stateRoot } });
  assertSteps(report, { target: "refused" });
  assert.match(step(report, "target").summary, /is checked out in the primary checkout/);
  git(scene.root, "switch", "--quiet", "main");
  assertKept(scene);
  console.log("✓ Branch mode refuses the default branch, also under another --base, and a branch the primary checkout has out.");

  // With the local branch already gone, a merge commit the base no longer holds (the base was reset)
  // refuses landing, and the remote branch is kept.
  scene = mergedScene("base-reset");
  git(scene.root, "worktree", "remove", scene.worktree.path);
  git(scene.root, "branch", "-D", scene.branch);
  git(scene.origin, "update-ref", "refs/heads/main", git(scene.root, "rev-parse", "main"));
  report = await run(scene);
  assertSteps(report, { landing: "refused", "remote-branch": "not-run" });
  assert.match(step(report, "landing").summary, /merged commit .* is not in refs\/heads\/main/);
  assert.equal(tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "the remote branch is kept");
  console.log("✓ With the local branch gone, a merge commit the base no longer holds refuses before the remote branch is touched.");

  // Cleanup selects the worktree by its own name, never another worktree whose branch has that name.
  scene = mergedScene("exact");
  const twinPath = path.join(tmp, "worktrees", "twin-exact");
  git(scene.root, "worktree", "add", "--quiet", "-b", scene.worktree.name, twinPath, "main");
  const twinSeed = path.join(tmp, "seed-exact");
  fixture.commit(twinPath, "Twin work", { "twin.txt": "twin\n" });
  git(twinPath, "push", "--quiet", "origin", `HEAD:${scene.worktree.name}`);
  git(twinSeed, "fetch", "--quiet", "origin");
  git(twinSeed, "merge", "--quiet", "--squash", `origin/${scene.worktree.name}`);
  git(twinSeed, "commit", "--quiet", "-m", "Twin (#2)");
  git(twinSeed, "push", "--quiet", "origin", "main");
  report = await run(scene);
  assertSteps(report, { cleanup: "ok" });
  assertGone(scene);
  assert.ok(fs.existsSync(twinPath), "the worktree whose branch shares the name is kept");
  console.log("✓ Cleanup removes only the named worktree, not another whose branch has that name.");

  // A failed CI run for the merge commit.
  scene = mergedScene("ci-failed");
  report = await run(scene, { runs: [{ id: 7, name: "check", status: "completed", conclusion: "failure", url: "https://example.test/runs/7" }] });
  assertSteps(report, { ci: "refused" });
  assert.match(step(report, "ci").summary, /CI failed .*check \(failure\)/);
  assertKept(scene);
  console.log("✓ A failed CI run for the merge commit is refused before anything is removed.");

  // A post-merge command that exits non-zero: reported, cleanup still runs, not safe to archive.
  scene = mergedScene("post-merge-fails", { postMerge: { schemaVersion: 1, commands: [{ name: "Fails", argv: [process.execPath, "-e", "process.exit(4)"] }, { name: "Missing", argv: ["roborepo-no-such-program"] }, { name: "Passes", argv: [process.execPath, "-e", ""] }] } });
  const started = [];
  report = await run(scene, { onCommandStart: (command) => started.push(command.name) });
  assertSteps(report, { "post-merge": "failed", cleanup: "ok" });
  assert.deepEqual(started, ["Fails", "Missing", "Passes"]);
  // A command with a stop reason is named by that reason, not by an exit code.
  assert.match(step(report, "post-merge").summary, /2 of 3 commands failed: Fails \(exit 4\), Missing \(spawn roborepo-no-such-program ENOENT\)/);
  assert.equal(report.safeToArchive, false);
  assertGone(scene);
  console.log("✓ A failing post-merge command is reported; cleanup still ran, and the session is not marked safe to archive.");

  // An invalid post-merge file runs nothing.
  scene = mergedScene("post-merge-invalid", { postMerge: { schemaVersion: 1, commands: [{ name: "Shell", argv: "echo hi" }] } });
  started.length = 0;
  report = await run(scene, { onCommandStart: (command) => started.push(command.name) });
  assertSteps(report, { "post-merge": "failed" });
  assert.match(step(report, "post-merge").summary, /invalid, so no command ran/);
  assert.deepEqual(started, []);
  console.log("✓ An invalid post-merge file is reported and no command runs.");

  // The worktree is removed before cleanup (as the post-merge cleanup hook can do).
  scene = mergedScene("hook-removed");
  report = await run(scene, {
    stop: async (worktreePath) => {
      git(scene.root, "worktree", "remove", worktreePath);
      git(scene.root, "branch", "-D", scene.branch);
      return { ok: true, supported: true, warnings: [], servers: [] };
    },
  });
  assertSteps(report, { cleanup: "skipped" });
  assert.equal(report.safeToArchive, true);
  console.log("✓ A worktree removed mid-run is reported skipped and the wrap-up succeeds.");

  // An earlier removal left a pending branch retirement, and the base is reset mid-run: landing is
  // proven again before that retirement is retried, so the branch is kept.
  scene = mergedScene("pending-retirement");
  const pendingId = randomUUID();
  const pendingFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${pendingId}.json`);
  try {
    report = await run(scene, {
      stop: async (worktreePath) => {
        const name = path.basename(git(worktreePath, "rev-parse", "--absolute-git-dir"));
        git(scene.root, "worktree", "remove", worktreePath);
        const now = Date.now();
        write(pendingFile, JSON.stringify({
          id: pendingId, state: "checkout-removed", scope: "proof",
          target: { repositoryId: fs.realpathSync(scene.root), path: worktreePath, name, branch: scene.branch, tip: scene.head },
          createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * 86400000).toISOString(),
        }));
        git(scene.root, "reset", "--quiet", "--hard", "HEAD~1");
        return { ok: true, supported: true, warnings: [], servers: [] };
      },
    });
    assertSteps(report, { cleanup: "refused" });
    assert.match(step(report, "cleanup").summary, /could not be proven again/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch kept");
    assert.equal(report.safeToArchive, false);
  } finally {
    fs.rmSync(pendingFile, { force: true });
  }
  console.log("✓ A pending branch retirement is not retried once a base reset leaves the branch's landing unproven.");

  // The worktree is removed mid-run, and a pending retirement under the same worktree name belongs to
  // another branch: only the proven branch is deleted, and the other is left alone.
  scene = mergedScene("reused-name");
  const otherBranch = "other/reused-name";
  git(scene.root, "branch", otherBranch, scene.head);
  const reusedId = randomUUID();
  const reusedFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${reusedId}.json`);
  try {
    report = await run(scene, {
      stop: async (worktreePath) => {
        const name = path.basename(git(worktreePath, "rev-parse", "--absolute-git-dir"));
        git(scene.root, "worktree", "remove", worktreePath);
        write(reusedFile, JSON.stringify({
          id: reusedId, state: "checkout-removed", scope: "proof",
          target: { repositoryId: fs.realpathSync(scene.root), path: worktreePath, name, branch: otherBranch, tip: scene.head },
          createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
        }));
        return { ok: true, supported: true, warnings: [], servers: [] };
      },
    });
    assertSteps(report, { cleanup: "ok" });
    assert.notEqual(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "the proven branch is deleted");
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${otherBranch}`).status, 0, "the other branch is kept");
  } finally {
    fs.rmSync(reusedFile, { force: true });
  }
  console.log("✓ A pending retirement for another branch under a reused worktree name is left alone.");

  // A retry bound to the record wrap-up checked keeps the branch when the record it reads under the
  // lock differs (another cleanup changed it in between), and retires it when the record matches.
  scene = mergedScene("bound-record");
  const boundName = path.basename(git(scene.worktree.path, "rev-parse", "--absolute-git-dir"));
  git(scene.root, "worktree", "remove", scene.worktree.path);
  const boundId = randomUUID();
  const boundFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${boundId}.json`);
  const boundRoot = fs.realpathSync(scene.root);
  write(boundFile, JSON.stringify({
    id: boundId, state: "checkout-removed", scope: "proof",
    target: { repositoryId: boundRoot, path: scene.worktree.path, name: boundName, branch: scene.branch, tip: scene.head },
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  }));
  try {
    const changed = await retryBranchRetirement(boundRoot, boundName, { apply: true, stateRoot, expect: { id: randomUUID(), branch: scene.branch, tip: scene.head } });
    assert.equal(changed.action, "kept");
    assert.match(changed.reason, /changed since it was checked/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "branch kept for a changed record");
    // The binding wrap-up passes when it checked no record matches even a single pending one.
    const unbound = await retryBranchRetirement(boundRoot, boundName, { apply: true, stateRoot, expect: { id: null, branch: null, tip: null } });
    assert.equal(unbound.action, "kept");
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "branch kept when no record was checked");
    const reappeared = await retryBranchRetirement(boundRoot, boundName, { apply: true, stateRoot, expect: { id: boundId, branch: scene.branch, tip: scene.head, absent: true } });
    assert.equal(reappeared.action, "kept");
    assert.match(reappeared.reason, /reappeared since it was checked/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "branch kept when it was checked as gone");
    const matched = await retryBranchRetirement(boundRoot, boundName, { apply: true, stateRoot, expect: { id: boundId, branch: scene.branch, tip: scene.head } });
    assert.equal(matched.action, "removed");
    assert.notEqual(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "branch retired for the checked record");
  } finally {
    fs.rmSync(boundFile, { force: true });
  }
  console.log("✓ A pending-retirement retry acts only on the record that was checked.");

  // The primary checkout has another branch checked out: main moves through fetch main:main.
  scene = mergedScene("other-branch", { postMerge: { schemaVersion: 1, commands: [{ name: "Marker", argv: [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(path.join(tmp, "other-branch-marker"))}, '')`] }] } });
  git(scene.root, "switch", "--quiet", "-c", "topic");
  report = await run(scene);
  assertSteps(report, { "update-main": "ok", "post-merge": "refused", cleanup: "ok" });
  assert.equal(git(scene.root, "rev-parse", "main"), scene.merge);
  assert.equal(git(scene.root, "symbolic-ref", "--short", "HEAD"), "topic", "the checked-out branch is untouched");
  assert.match(step(report, "post-merge").summary, /does not have main checked out/);
  assert.equal(fs.existsSync(path.join(tmp, "other-branch-marker")), false, "no post-merge command ran against topic's files");
  assert.equal(report.primary, scene.root, "the report names the primary checkout for a rerun");
  assert.match(formatWrapUp(report), new RegExp(`Primary checkout: ${scene.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  console.log("✓ With another branch checked out in the primary checkout, main is updated, that branch untouched, post-merge commands wait, and the report names the checkout.");

  // A refused update-main is reported, the run continues against origin/main, and the post-merge
  // commands do not run against the primary checkout's old files.
  scene = mergedScene("update-refused", { postMerge: { schemaVersion: 1, commands: [{ name: "Marker", argv: [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(path.join(tmp, "refused-marker"))}, '')`] }] } });
  write(path.join(scene.root, "feature.txt"), "in the way\n");
  started.length = 0;
  report = await run(scene, { onCommandStart: (command) => started.push(command.name) });
  assertSteps(report, { "update-main": "refused", landing: "ok", "post-merge": "refused", cleanup: "ok" });
  assert.match(step(report, "post-merge").summary, /main was not updated/);
  assert.deepEqual(started, []);
  assert.equal(fs.existsSync(path.join(tmp, "refused-marker")), false);
  assert.equal(report.safeToArchive, false);
  console.log("✓ A refused update-main is reported, landing is checked against origin/main, and post-merge commands wait.");

  // An untracked file in the primary checkout the fast-forward does not touch.
  scene = mergedScene("primary-untracked");
  write(path.join(scene.root, "mine.txt"), "mine\n");
  report = await run(scene);
  assertSteps(report, { "update-main": "ok" });
  assert.equal(git(scene.root, "rev-parse", "main"), scene.merge);
  assert.equal(fs.readFileSync(path.join(scene.root, "mine.txt"), "utf8"), "mine\n");
  console.log("✓ An untracked file in the primary checkout is kept and main is updated.");

  // --dry-run changes nothing on disk or on the remote.
  scene = mergedScene("dry-run", { postMerge: { schemaVersion: 1, commands: [{ name: "Marker", argv: [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(path.join(tmp, "dry-marker"))}, '')`] }] } });
  write(path.join(scene.worktree.path, "leftover.txt"), "x\n");
  const deletes = [];
  report = await run(scene, { dryRun: true, onDelete: (branch) => deletes.push(branch) });
  assert.equal(report.ok, true, JSON.stringify(report.steps, null, 2));
  assert.equal(report.safeToArchive, false);
  for (const name of ["update-main", "post-merge", "remote-branch", "cleanup"]) assert.match(step(report, name).summary, /^would /, name);
  assert.notEqual(git(scene.root, "rev-parse", "main"), scene.merge);
  assert.equal(fs.existsSync(path.join(tmp, "dry-marker")), false);
  assert.deepEqual(deletes, []);
  assert.ok(fs.existsSync(path.join(scene.worktree.path, "leftover.txt")));
  assertKept(scene);
  assert.match(formatWrapUp(report), /Dry run: nothing was changed\.$/);
  console.log("✓ --dry-run reports every mutating step and changes nothing.");

  // Plan mode on a closed plan: the recorded absorbing commit is reused; a rerun skips the mutating
  // steps and runs the post-merge commands again.
  scene = mergedScene("plan-mode", { store: true, postMerge: { schemaVersion: 1, commands: [{ name: "Count", argv: [process.execPath, "-e", `require('fs').appendFileSync(${JSON.stringify(path.join(tmp, "plan-count"))}, 'x')`] }] } });
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  const planStore = fixture.storePath(scene.root);
  write(path.join(planStore, "plans/completed/plan-mode.md"), planDoc({ id: "pln12345", worktree: scene.worktree.name, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(planStore, "add", "plans/completed/plan-mode.md");
  git(planStore, "commit", "--quiet", "-m", "completed plan");
  const planStops = [];
  const planDeps = { stopPlan: async ({ selector }) => { planStops.push(selector); return { ok: true, supported: true, warnings: [], servers: [] }; } };
  report = await run(scene, { plan: "pln12345", ...planDeps });
  assertSteps(report, { target: "ok", "merge-evidence": "skipped", landing: "ok", ci: "ok", "post-merge": "ok", "remote-branch": "ok", cleanup: "ok" });
  assert.equal(step(report, "landing").evidence.reused, true, "the recorded absorbing commit was verified, not rescanned");
  assert.equal(step(report, "ci").evidence.commit, scene.merge);
  assert.deepEqual(planStops, ["pln12345"]);
  assert.equal(report.safeToArchive, true);
  assertGone(scene);
  report = await run(scene, { plan: "pln12345", ...planDeps });
  assertSteps(report, { landing: "skipped", servers: "skipped", "remote-branch": "skipped", cleanup: "skipped", "post-merge": "ok" });
  assert.equal(fs.readFileSync(path.join(tmp, "plan-count"), "utf8"), "xx", "the post-merge commands ran on both runs");
  console.log("✓ Plan mode reused the recorded absorbing commit and cleaned up; a rerun skipped each mutating step and ran the post-merge commands again.");

  // The plan-mode scene is reused by the refusals after these scenarios.
  const planModeScene = scene;

  // By plan, a remote branch the host refused to delete keeps the worktree and local branch, so a
  // rerun still knows the branch name; once the host allows it, the rerun wraps everything up.
  scene = mergedScene("plan-host-refuses", { store: true });
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  const refusesStore = fixture.storePath(scene.root);
  write(path.join(refusesStore, "plans/completed/plan-host-refuses.md"), planDoc({ id: "ref12345", worktree: scene.worktree.name, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(refusesStore, "add", "plans/completed/plan-host-refuses.md");
  git(refusesStore, "commit", "--quiet", "-m", "completed plan");
  report = await run(scene, { plan: "ref12345", deleteError: new Error("protected branch") });
  assertSteps(report, { "remote-branch": "failed", cleanup: "refused" });
  assert.match(step(report, "cleanup").summary, /kept the worktree and local branch .* because the remote branch was not deleted/);
  assertKept(scene);
  assert.equal(report.safeToArchive, false);
  report = await run(scene, { plan: "ref12345" });
  assertSteps(report, { "remote-branch": "ok", cleanup: "ok" });
  assertGone(scene);
  assert.equal(report.safeToArchive, true);
  console.log("✓ By plan, a refused remote delete keeps the worktree and branch, and a rerun finishes the wrap-up.");

  // By plan, a remote branch holding work pushed after the merge is kept (`refused`), and so are the
  // worktree and local branch.
  scene = mergedScene("plan-pushed-after", { store: true });
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  const pushedAfterClone = path.join(tmp, "pusher-plan-after");
  git(tmp, "clone", "--quiet", "--branch", scene.branch, scene.origin, pushedAfterClone);
  fixture.commit(pushedAfterClone, "Pushed after the merge", { "after.txt": "late\n" });
  git(pushedAfterClone, "push", "--quiet", "origin", `HEAD:${scene.branch}`);
  const pushedAfterStore = fixture.storePath(scene.root);
  write(path.join(pushedAfterStore, "plans/completed/plan-pushed-after.md"), planDoc({ id: "paf12345", worktree: scene.worktree.name, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(pushedAfterStore, "add", "plans/completed/plan-pushed-after.md");
  git(pushedAfterStore, "commit", "--quiet", "-m", "completed plan");
  report = await run(scene, { plan: "paf12345" });
  assertSteps(report, { "remote-branch": "refused", cleanup: "refused" });
  assert.match(step(report, "cleanup").summary, /kept the worktree and local branch .* because the remote branch was not deleted/);
  assertKept(scene);
  assert.equal(report.safeToArchive, false);
  console.log("✓ By plan, a remote branch with work pushed after the merge keeps the worktree and branch too.");

  // A push to the remote branch after wrap-up checked it (here, while the post-merge commands run)
  // is kept: the host deletes the branch only at the checked commit. Cleanup still runs.
  scene = mergedScene("pushed-during", { postMerge: { schemaVersion: 1, commands: [{ name: "Passes", argv: [process.execPath, "-e", ""] }] } });
  git(scene.root, "fetch", "--quiet", "origin");
  const deleted = [];
  report = await run(scene, { onCommandStart: () => {
    const pusher = path.join(tmp, "pusher-during");
    git(tmp, "clone", "--quiet", "--branch", scene.branch, scene.origin, pusher);
    scene.late = fixture.commit(pusher, "Pushed during wrap-up", { "during.txt": "late\n" });
    git(pusher, "push", "--quiet", "origin", `HEAD:${scene.branch}`);
  }, onDelete: (branch, expectedOid) => deleted.push({ branch, expectedOid }) });
  assertSteps(report, { "post-merge": "ok", "remote-branch": "refused", cleanup: "ok" });
  assert.deepEqual(deleted, [{ branch: scene.branch, expectedOid: scene.head }], "the delete names the commit the guard checked");
  assert.match(step(report, "remote-branch").summary, /moved past .* after it was checked, so it was kept/);
  assert.equal(git(scene.origin, "rev-parse", `refs/heads/${scene.branch}`), scene.late, "the pushed commit survives");
  assert.equal(fs.existsSync(scene.worktree.path), false, "the landed worktree is still removed");
  assert.equal(report.safeToArchive, false);
  console.log("✓ A push to the remote branch after the check is kept, the row is refused, and cleanup still runs.");

  // A fast-forward merge: the branch's commits sit on main's own line, and cleanup accepts the
  // merged pull request's head as proof that they landed.
  scene = mergedScene("fast-forward", { fastForward: true });
  assert.equal(scene.merge, scene.head, "the merge was a fast-forward");
  report = await run(scene);
  assertSteps(report, { landing: "ok", "remote-branch": "ok", cleanup: "ok" });
  assert.equal(report.safeToArchive, true);
  assertGone(scene);
  console.log("✓ A fast-forward merge is wrapped up: the worktree, local branch, and remote branch are removed.");

  // Local main has a commit origin/main lacks: post-merge commands are read from origin/main and
  // wait, since the primary checkout's files are not the merged base.
  scene = mergedScene("local-ahead", { postMerge: { schemaVersion: 1, commands: [{ name: "Marker", argv: [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(path.join(tmp, "local-ahead-marker"))}, '')`] }] } });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  fixture.commit(scene.root, "Unpushed", { "unpushed.txt": "local\n" });
  report = await run(scene);
  assertSteps(report, { "update-main": "ok", "post-merge": "refused", cleanup: "ok" });
  assert.match(step(report, "post-merge").summary, /local main is at .*, not origin\/main/);
  assert.equal(fs.existsSync(path.join(tmp, "local-ahead-marker")), false, "no command ran from the unpushed commit");
  assert.equal(report.safeToArchive, false);
  console.log("✓ With unpushed commits on local main, post-merge commands wait and the session is not safe to archive.");

  // Plan mode after its worktree and branch are gone, while a remote branch by the worktree's name
  // remains: the deletion cannot be confirmed, so the session is not safe to archive.
  scene = mergedScene("plan-gone", { store: true });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  git(scene.worktree.path, "push", "--quiet", "origin", `HEAD:refs/heads/${scene.worktree.name}`);
  git(scene.root, "worktree", "remove", "--force", scene.worktree.path);
  git(scene.root, "branch", "-D", scene.branch);
  const goneStore = fixture.storePath(scene.root);
  write(path.join(goneStore, "plans/completed/plan-gone.md"), planDoc({ id: "gon12345", worktree: scene.worktree.name, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(goneStore, "add", "plans/completed/plan-gone.md");
  git(goneStore, "commit", "--quiet", "-m", "completed plan");
  report = await run(scene, { plan: "gon12345" });
  assertSteps(report, { "remote-branch": "refused", cleanup: "skipped" });
  assert.match(step(report, "remote-branch").summary, new RegExp(`still has a branch named ${scene.worktree.name}`));
  assert.equal(report.safeToArchive, false);
  git(scene.origin, "branch", "-D", scene.worktree.name);
  report = await run(scene, { plan: "gon12345" });
  assertSteps(report, { "remote-branch": "skipped" });
  console.log("✓ Plan mode with its worktree gone refuses to confirm a remote branch still named for it, and skips once it is gone.");

  // Plan mode with its worktree already gone and its branch left to a pending retirement: when the
  // base is reset mid-run, landing is proven again before the retirement runs, so the branch is kept.
  // The repo's post-merge command resets the base, after landing was checked.
  scene = mergedScene("plan-pending", { store: true, postMerge: { schemaVersion: 1, commands: [{ name: "Reset base", argv: ["git", "reset", "--quiet", "--hard", "HEAD~1"] }] } });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  git(scene.origin, "branch", "-D", scene.branch);
  const planPendingName = path.basename(git(scene.worktree.path, "rev-parse", "--absolute-git-dir"));
  git(scene.root, "worktree", "remove", "--force", scene.worktree.path);
  const planPendingId = randomUUID();
  const planPendingFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${planPendingId}.json`);
  write(planPendingFile, JSON.stringify({
    id: planPendingId, state: "checkout-removed", scope: "proof",
    target: { repositoryId: fs.realpathSync(scene.root), path: scene.worktree.path, name: planPendingName, branch: scene.branch, tip: scene.head },
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  }));
  const pendingStore = fixture.storePath(scene.root);
  write(path.join(pendingStore, "plans/completed/plan-pending.md"), planDoc({ id: "pnd12345", worktree: planPendingName, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(pendingStore, "add", "plans/completed/plan-pending.md");
  git(pendingStore, "commit", "--quiet", "-m", "completed plan");
  try {
    report = await run(scene, { plan: "pnd12345" });
    assertSteps(report, { "post-merge": "ok", cleanup: "refused" });
    assert.match(step(report, "cleanup").summary, /which an earlier removal left behind: its landing .* could not be proven again/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch kept");
    assert.equal(report.safeToArchive, false);
  } finally {
    fs.rmSync(planPendingFile, { force: true });
  }
  console.log("✓ Plan mode with its worktree gone re-proves landing before a pending branch retirement, and keeps the branch after a base reset.");

  // The same, with the base intact: a record whose tip no longer matches the branch keeps it and
  // holds the session open; once the record matches, landing is proven and the branch is retired.
  scene = mergedScene("plan-retire", { store: true });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  git(scene.origin, "branch", "-D", scene.branch);
  const planRetireName = path.basename(git(scene.worktree.path, "rev-parse", "--absolute-git-dir"));
  git(scene.root, "worktree", "remove", "--force", scene.worktree.path);
  const planRetireId = randomUUID();
  const planRetireFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${planRetireId}.json`);
  const retireRecord = (tip) => write(planRetireFile, JSON.stringify({
    id: planRetireId, state: "checkout-removed", scope: "proof",
    target: { repositoryId: fs.realpathSync(scene.root), path: scene.worktree.path, name: planRetireName, branch: scene.branch, tip },
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  }));
  const retireStore = fixture.storePath(scene.root);
  write(path.join(retireStore, "plans/completed/plan-retire.md"), planDoc({ id: "ret12345", worktree: planRetireName, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(retireStore, "add", "plans/completed/plan-retire.md");
  git(retireStore, "commit", "--quiet", "-m", "completed plan");
  try {
    retireRecord(scene.merge);
    report = await run(scene, { plan: "ret12345" });
    assertSteps(report, { cleanup: "refused" });
    assert.match(step(report, "cleanup").summary, /kept local branch .*, which an earlier removal left behind: branch moved/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch kept");
    assert.equal(report.safeToArchive, false);
    // Two records for one name are ambiguous: none is retried, and the branch still here is named.
    retireRecord(scene.head);
    const secondRetireFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${randomUUID()}.json`);
    fs.copyFileSync(planRetireFile, secondRetireFile);
    try {
      report = await run(scene, { plan: "ret12345" });
    } finally {
      fs.rmSync(secondRetireFile, { force: true });
    }
    assertSteps(report, { cleanup: "refused" });
    assert.match(step(report, "cleanup").summary, new RegExp(`kept local branch ${scene.branch}: more than one earlier removal is pending`));
    assert.deepEqual(step(report, "cleanup").evidence.branches, [scene.branch]);
    assert.equal(report.safeToArchive, false);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch kept");
    // A dry run says it would retire the branch and changes nothing.
    report = await run(scene, { plan: "ret12345", dryRun: true });
    assertSteps(report, { cleanup: "ok" });
    assert.match(step(report, "cleanup").summary, /would retire local branch .*, which an earlier removal left behind/);
    assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "dry run keeps the branch");
    assert.ok(fs.existsSync(planRetireFile), "dry run keeps the pending record");
    report = await run(scene, { plan: "ret12345" });
    assertSteps(report, { "remote-branch": "skipped", cleanup: "ok" });
    assert.match(step(report, "cleanup").summary, new RegExp(`retired local branch ${scene.branch}, which an earlier removal left behind`));
    assert.notEqual(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch retired");
    assert.equal(fs.existsSync(planRetireFile), false, "the pending record is cleared");
    assert.equal(report.safeToArchive, true);
    // A record whose branch is already gone is only cleared, and says so.
    retireRecord(scene.head);
    report = await run(scene, { plan: "ret12345" });
    assertSteps(report, { cleanup: "ok" });
    assert.match(step(report, "cleanup").summary, /cleared an earlier removal's pending record; its branch was already gone/);
    assert.equal(fs.existsSync(planRetireFile), false, "the stale record is cleared");
    // Several records whose branches are all gone hold nothing open.
    retireRecord(scene.head);
    const thirdRetireFile = path.join(stateRoot, "worktree-cleanup", "transactions", `${randomUUID()}.json`);
    fs.copyFileSync(planRetireFile, thirdRetireFile);
    try {
      report = await run(scene, { plan: "ret12345" });
    } finally {
      fs.rmSync(thirdRetireFile, { force: true });
    }
    assertSteps(report, { cleanup: "skipped" });
    assert.equal(report.safeToArchive, true);
  } finally {
    fs.rmSync(planRetireFile, { force: true });
  }
  console.log("✓ Plan mode retires a branch an earlier removal left behind once its landing is proven, and holds the session open while the retry cannot run.");

  // Plan mode where the branch has no local ref and was not on the remote at this run's fetch: a
  // remote branch created after the fetch is someone else's and is not deleted.
  scene = mergedScene("plan-unborn", { store: true });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  git(scene.origin, "branch", "-D", scene.branch);
  git(scene.root, "update-ref", "-d", `refs/remotes/origin/${scene.branch}`);
  git(scene.root, "update-ref", "-d", `refs/heads/${scene.branch}`);
  const unbornStore = fixture.storePath(scene.root);
  write(path.join(unbornStore, "plans/completed/plan-unborn.md"), planDoc({ id: "unb12345", worktree: scene.worktree.name, tasks: ["- [x] Build the thing."], extra: `\n## Verification\n\n- Absorbing commit: ${scene.merge}\n` }));
  git(unbornStore, "add", "plans/completed/plan-unborn.md");
  git(unbornStore, "commit", "--quiet", "-m", "completed plan");
  const unbornDeletes = [];
  report = await run(scene, { plan: "unb12345", onDelete: (branch) => unbornDeletes.push(branch), stopPlan: async () => {
    // Written in the bare origin directly: a push from this repo would also set its tracking ref.
    git(scene.origin, "update-ref", `refs/heads/${scene.branch}`, scene.head);
    return { ok: true, supported: true, warnings: [], servers: [] };
  } });
  assertSteps(report, { "remote-branch": "skipped" });
  assert.match(step(report, "remote-branch").summary, /was not on origin when this run fetched/);
  assert.deepEqual(unbornDeletes, [], "no delete was sent without an expected commit");
  assert.equal(git(scene.origin, "rev-parse", `refs/heads/${scene.branch}`), scene.head, "the branch created after the fetch survives");
  console.log("✓ Plan mode never deletes a remote branch that was not there when the run fetched.");
  scene = planModeScene;

  // Plan mode refuses a plan it cannot find, and one that has not closed.
  report = await run(scene, { plan: "own-missing" });
  assertSteps(report, { target: "refused" });
  write(path.join(planStore, "plans/review/open-plan.md"), planDoc({ id: "rev12345", worktree: "elsewhere" }));
  git(planStore, "add", "plans/review/open-plan.md");
  git(planStore, "commit", "--quiet", "-m", "review plan");
  report = await run(scene, { plan: "rev12345" });
  assertSteps(report, { target: "refused", "update-main": "not-run" });
  assert.match(step(report, "target").summary, /is in review\/, not completed\/; \/plan-close closes it/);
  // A closed plan whose worktree has the base branch checked out is refused, so that branch is never removed.
  git(scene.root, "push", "--quiet", "origin", "main:release");
  const releaseTree = fixture.worktree(scene.root, "release-holder");
  git(releaseTree.path, "switch", "--quiet", "--detach");
  git(scene.root, "branch", "-D", "release-holder");
  git(releaseTree.path, "switch", "--quiet", "-c", "release", "origin/release");
  write(path.join(planStore, "plans/completed/on-base.md"), planDoc({ id: "bas12345", worktree: releaseTree.name, tasks: ["- [x] Build the thing."] }));
  git(planStore, "add", "plans/completed/on-base.md");
  git(planStore, "commit", "--quiet", "-m", "plan on base");
  report = await wrapUp({ cwd: scene.root, plan: "bas12345", base: "release", deps: { forge: async () => null, stateRoot } });
  assertSteps(report, { target: "refused", cleanup: "not-run" });
  assert.match(step(report, "target").summary, /has release checked out, which is the base branch/);
  assert.ok(fs.existsSync(releaseTree.path));
  assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", "refs/heads/release").status, 0, "the release branch is kept");
  console.log("✓ Plan mode refuses a plan whose worktree has the base branch out.");
  console.log("✓ Plan mode refuses a plan it cannot find and one that is not closed.");

  // The GitHub adapter's three post-merge calls, against a fake gh on PATH.
  if (process.platform === "win32") {
    console.log("skip: fake gh executable checks require a POSIX executable fixture");
  } else {
    const { githubPullRequests } = await import("../../modules/forge/providers/github/pull-requests.mjs");
    const bin = path.join(tmp, "gh-bin");
    const log = path.join(tmp, "gh.log");
    write(path.join(bin, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "pr") process.stdout.write(JSON.stringify([{ number: 9, headRefName: "feature/x", mergeCommit: { oid: "abc" }, state: "MERGED" }]));
if (args[0] === "run") process.stdout.write(JSON.stringify([{ databaseId: 3, name: "check", headBranch: "main", headSha: "abc", status: "completed", conclusion: "success", url: "u" }]));
if (args[0] === "api" && args[1] === "graphql" && args.some((arg) => arg.startsWith("query=query("))) process.stdout.write(JSON.stringify({ data: { repository: { id: "R_1" } } }));
if (args[0] === "api" && args[1] === "graphql" && args.some((arg) => arg.startsWith("query=mutation(")) && !args.includes("ref=refs/heads/feature/ok")) {
  process.stdout.write(JSON.stringify({ errors: [{ message: "Something went wrong while executing your query." }] }));
  process.stderr.write("gh: Something went wrong while executing your query.\\n");
  process.exit(1);
}
if (args[0] === "api" && args.at(-1).endsWith("/git/ref/heads/feature/moved")) process.stdout.write(JSON.stringify({ object: { sha: "def" } }));
if (args[0] === "api" && args.at(-1).endsWith("/git/ref/heads/feature/vanished")) {
  process.stdout.write(JSON.stringify({ message: "Not Found" }));
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}
if (args[0] === "api" && args.at(-1).endsWith("/gone")) {
  process.stdout.write(JSON.stringify({ message: "Reference does not exist" }));
  process.stderr.write("gh: Reference does not exist (HTTP 422)\\n");
  process.exit(1);
}
`);
    fs.chmodSync(path.join(bin, "gh"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      const repo = "github.com/example/project";
      assert.equal((await githubPullRequests.findMergedPullRequests(tmp, repo, "feature/x"))[0].mergeCommit.oid, "abc");
      assert.deepEqual(await githubPullRequests.commitCheckRuns(tmp, repo, "abc"), [{ id: 3, name: "check", headBranch: "main", headSha: "abc", status: "completed", conclusion: "success", url: "u" }]);
      assert.equal(await githubPullRequests.deleteBranch(tmp, repo, "feature/x y"), "deleted");
      assert.equal(await githubPullRequests.deleteBranch(tmp, repo, "feature/gone"), "already-gone");
      assert.equal(await githubPullRequests.deleteBranch(tmp, repo, "feature/ok", { expectedOid: "abc" }), "deleted");
      assert.equal(await githubPullRequests.deleteBranch(tmp, repo, "feature/moved", { expectedOid: "abc" }), "moved");
      assert.equal(await githubPullRequests.deleteBranch(tmp, repo, "feature/vanished", { expectedOid: "abc" }), "already-gone");
      const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      assert.deepEqual(calls[0], ["pr", "list", "--repo", repo, "--head", "feature/x", "--state", "merged", "--json", "number,headRefName,headRefOid,baseRefName,isCrossRepository,state,url,mergeCommit,mergedAt"]);
      assert.deepEqual(calls[1], ["run", "list", "--repo", repo, "--commit", "abc", "--limit", "100", "--json", "databaseId,name,headBranch,headSha,status,conclusion,url"]);
      assert.deepEqual(calls[2], ["api", "--hostname", "github.com", "--method", "DELETE", "repos/example/project/git/refs/heads/feature/x%20y"]);
      // The conditional delete: the repository id, then one atomic updateRefs guarded by beforeOid.
      assert.deepEqual(calls[4].slice(0, 4), ["api", "graphql", "--hostname", "github.com"]);
      assert.deepEqual(calls[4].slice(-4), ["-f", "owner=example", "-f", "name=project"]);
      assert.match(calls[5][5], /^query=mutation\(.*updateRefs\(input: \{ repositoryId: \$id, refUpdates: \[\{ name: \$ref, beforeOid: \$before, afterOid: \$after \}\] \}\)/);
      assert.deepEqual(calls[5].slice(6), ["-f", "id=R_1", "-f", "ref=refs/heads/feature/ok", "-f", "before=abc", "-f", "after=000"]);
      // A refused update is read back to tell a moved branch from a missing one.
      assert.deepEqual(calls[8], ["api", "--hostname", "github.com", "repos/example/project/git/ref/heads/feature/moved"]);
    } finally {
      process.env.PATH = savedPath;
    }
    console.log("✓ The GitHub adapter finds merged pull requests, reads a commit's runs, and deletes a branch, conditionally on its commit when asked, pinned to github.com.");
  }

  // Neither skill's prose runs a Git or gh command that wrap-up runs.
  for (const skill of ["globals/packages/merged-pr-wrapup/skills/merged-pr-wrapup/SKILL.md", "globals/packages/quick-change-close/skills/quick-change-close/SKILL.md", "globals/packages/plan-suite/skills/plan-close/SKILL.md"]) {
    const text = fs.readFileSync(path.join(repoRoot, skill), "utf8");
    for (const pattern of [/git push \S+ --delete/, /gh pr view/, /gh run list/, /git merge-base --is-ancestor/, /git merge-tree/, /git merge --ff-only/, /git fetch <remote> <base>:<base>/, /plans stop-servers/, /worktrees cleanup --/, /worktrees discard/, /git ls-files/, /mv -- /]) {
      assert.doesNotMatch(text, pattern, `${skill} still runs a step wrap-up owns: ${pattern}`);
    }
  }
  console.log("✓ The skills' prose runs none of the Git, gh, or cleanup commands wrap-up owns.");
} finally {
  fixture.cleanup();
}

// A repository whose `feature/<name>` branch has its own commit, pushed, then squash-merged into
// origin/main from a separate clone, as a host merge would. Returns the paths and commits.
function mergedScene(name, { store = false, postMerge = null, beforeMerge = null, fastForward = false } = {}) {
  const root = fixture.repository(`repo-${name}`, { "README.md": "fixture\n" }, { store });
  const origin = git(root, "remote", "get-url", "origin");
  const branch = `feature/${name}`;
  const worktree = fixture.worktree(root, branch);
  const files = { "feature.txt": `feature ${name}\n` };
  if (postMerge) files[".roborepo/post-merge.json"] = JSON.stringify(postMerge);
  const scene = { root, origin, branch, worktree, head: fixture.commit(worktree.path, "Feature", files) };
  git(worktree.path, "push", "--quiet", "origin", `${branch}:${branch}`);
  // A change the host makes to the pull request's branch before it merges, which the worktree never pulls.
  if (beforeMerge) beforeMerge(scene);
  const seed = path.join(tmp, `seed-${name}`);
  git(tmp, "clone", "--quiet", origin, seed);
  if (fastForward) {
    git(seed, "merge", "--quiet", "--ff-only", `origin/${branch}`);
  } else {
    git(seed, "merge", "--quiet", "--squash", `origin/${branch}`);
    git(seed, "commit", "--quiet", "-m", `Feature (#1)`);
  }
  git(seed, "push", "--quiet", "origin", "main");
  return { ...scene, merge: git(seed, "rev-parse", "HEAD") };
}

// A fake pull-request adapter: one merged pull request for the scene's branch, check runs as given,
// and branch deletion in the bare origin.
async function run(scene, { plan = null, dryRun = false, runs = [{ id: 1, name: "check", status: "completed", conclusion: "success", url: "https://example.test/runs/1" }], stop = null, stopPlan = null, onCommandStart = () => {}, onDelete = () => {}, deleteError = null, findError = null, runsError = null, prHead = null } = {}) {
  const pullRequests = {
    findMergedPullRequests: async (_cwd, _repo, branch) => { if (findError) throw findError; return branch === scene.branch ? [{
      number: 1, headRefName: scene.branch, headRefOid: prHead ?? scene.head, baseRefName: "main", isCrossRepository: false,
      state: "MERGED", url: "https://example.test/pull/1", mergeCommit: { oid: scene.merge }, mergedAt: "2026-12-06T00:00:00Z",
    }] : []; },
    commitCheckRuns: async (_cwd, _repo, sha) => { if (runsError) throw runsError; return runs.map((item) => ({ ...item, headSha: sha })); },
    deleteBranch: async (_cwd, _repo, branch, { expectedOid = null } = {}) => {
      if (deleteError) throw deleteError;
      onDelete(branch, expectedOid);
      const current = tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
      if (current.status !== 0) return "already-gone";
      if (expectedOid && current.stdout.trim() !== expectedOid) return "moved";
      return tryGit(scene.origin, "branch", "-D", branch).status === 0 ? "deleted" : "already-gone";
    },
  };
  const noServers = async () => ({ ok: true, supported: true, warnings: [], servers: [] });
  return wrapUp({
    cwd: fs.existsSync(scene.worktree.path) ? scene.worktree.path : scene.root,
    branch: plan ? null : scene.branch,
    plan,
    dryRun,
    deps: {
      forge: async () => ({ pullRequests, repo: "example.test/example/project" }),
      stop: stop ?? noServers,
      stopPlan: stopPlan ?? noServers,
      discover: async () => ({ instances: [] }),
      callerPids: [process.pid],
      stateRoot,
      onCommandStart,
    },
  });
}

function step(report, name) {
  return report.steps.find((row) => row.step === name);
}

function assertSteps(report, expected) {
  const actual = Object.fromEntries(Object.keys(expected).map((name) => [name, step(report, name)?.status]));
  assert.deepEqual(actual, expected, JSON.stringify(report.steps, null, 2));
}

function assertGone(scene) {
  assert.equal(fs.existsSync(scene.worktree.path), false, "worktree removed");
  assert.notEqual(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch deleted");
  assert.notEqual(tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "remote branch deleted");
}

function assertKept(scene) {
  assert.ok(fs.existsSync(scene.worktree.path), "worktree kept");
  assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "local branch kept");
  assert.equal(tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status, 0, "remote branch kept");
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
