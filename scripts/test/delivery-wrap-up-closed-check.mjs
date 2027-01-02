// `roborepo delivery wrap-up` for branches no pull request merged: `--closed`, for a pull request closed
// without merging, and a branch whose work reached the base another way. Real Git repos with a bare
// origin that keeps `refs/pull/<number>/head`, as a host does; the host's answers are a fake adapter.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { assertSteps, createMergedScenes, step, write } from "./lib/merged-scene.mjs";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";

const fixture = createPlanFixture("roborepo-wrap-up-closed-");
const { tmp, git, tryGit } = fixture;
const { mergedScene, hostFor, addPlan } = createMergedScenes(fixture);
const stateRoot = path.join(tmp, "home", ".roborepo");
process.env.ROBOREPO_STATE_ROOT = stateRoot;
const { wrapUp, formatWrapUp } = await import("../../modules/delivery/wrap-up.mjs");
const { postMerge } = await import("../../modules/delivery/post-merge-commands.mjs");
const REFERENCE = "refs/pull/7/head";

try {
  // Everything the pull request holds, plus files Git never tracked.
  let scene = closedScene("closed");
  write(path.join(scene.worktree.path, "notes/only.md"), "only file in its folder\n");
  write(path.join(scene.worktree.path, "secret.local"), "ignored\n");
  write(path.join(scene.worktree.path, "node_modules/dep/index.js"), "build output\n");
  const before = snapshot(scene);
  let report = await run(scene, { dryRun: true });
  assertSteps(report, { "merge-evidence": "ok", landing: "skipped", ci: "skipped", "remote-branch": "ok", cleanup: "ok" });
  assert.match(step(report, "cleanup").summary, /^would move 2 untracked or ignored files .*notes\/only\.md, secret\.local.* then remove worktree/);
  assert.equal(report.restoreCommand, null);
  assert.deepEqual(snapshot(scene), before, "a dry run changes nothing");
  assert.equal(fs.existsSync(path.join(stateRoot, "worktree-cleanup", "transactions")), false, "a dry run issues no discard receipt");

  report = await run(scene);
  assertSteps(report, { "merge-evidence": "ok", landing: "skipped", ci: "skipped", servers: "skipped", "remote-branch": "ok", cleanup: "ok" });
  assertGone(scene);
  const { folder } = step(report, "cleanup").evidence.leftovers;
  assert.equal(fs.readFileSync(path.join(folder, "notes/only.md"), "utf8"), "only file in its folder\n");
  assert.equal(fs.readFileSync(path.join(folder, "secret.local"), "utf8"), "ignored\n");
  assert.equal(fs.existsSync(path.join(folder, "node_modules")), false, "build output is not kept");
  assert.match(formatWrapUp(report), new RegExp(`To bring the branch back: git fetch origin ${REFERENCE}:refs/heads/${scene.branch}`));
  git(scene.root, ...report.restoreCommand.split(" ").slice(1));
  assert.equal(git(scene.root, "rev-parse", scene.branch), scene.head, "the printed command restores the branch");
  console.log("✓ A closed pull request's worktree and branches are removed, loose files go to scratch, and the printed command brings the branch back.");

  // Each failed proof keeps the worktree and both branches.
  const refusals = [
    ["open", { status: { state: "open" } }, /#7 is still open/],
    ["draft", { status: { state: "draft" } }, /#7 is still open/],
    ["merged", { status: { state: "merged" } }, /#7 merged; run this command without --closed/],
    ["none", { status: null }, /no pull request from feature\/none was found/],
    ["reopened", { checks: { state: "OPEN" } }, /#7 is open now, not closed/],
    ["no-reference", { reference: null }, /keeps no copy of pull request #7's commits/],
    ["other-reference", { reference: { reference: REFERENCE, commit: "a".repeat(40) } }, /lasting copy of pull request #7 is at aaaaaaaaaaaa/],
    ["unfetchable", { before: (s) => git(s.origin, "update-ref", "-d", REFERENCE) }, /refs\/pull\/7\/head could not be fetched from origin/],
    ["offline", { statusError: new Error("offline") }, /could not be asked .*offline/],
    ["local-extra", { before: (s) => fixture.commit(s.worktree.path, "Local only", { "late.txt": "late\n" }) }, /local branch feature\/local-extra has commits that are not in pull request #7: .*Local only/],
    ["remote-extra", { before: remoteExtra }, /origin\/feature\/remote-extra has commits that are not in pull request #7: .*Pushed after closing/],
    ["tracked", { before: (s) => fs.appendFileSync(path.join(s.worktree.path, "feature.txt"), "uncommitted\n") }, /uncommitted changes to tracked files: feature\.txt/],
    ["inside", { cwd: (s) => s.worktree.path }, /runs inside worktree/],
    ["locked", { before: lockWithLooseFile }, /cannot be removed: worktree locked/],
    ["locked-dry", { before: lockWithLooseFile, dryRun: true }, /cannot be removed: worktree locked/],
  ];
  for (const [name, { before: prepare, ...options }, reason] of refusals) {
    scene = closedScene(name);
    prepare?.(scene);
    report = await run(scene, options);
    assertSteps(report, { "merge-evidence": "refused", cleanup: "not-run", "remote-branch": "not-run" });
    assert.match(step(report, "merge-evidence").summary, reason);
    assertKept(scene);
    if (prepare === lockWithLooseFile) assert.equal(fs.existsSync(path.join(scene.worktree.path, "keep.md")), true, "a refusal known up front moves nothing");
  }
  console.log(`✓ Each of ${refusals.length} failed proofs keeps the worktree and both branches, and names what failed.`);

  // A comparison Git could not make is a refusal of its own, not a claim of extra commits.
  scene = closedScene("incomparable");
  const shims = path.join(tmp, "shims");
  const realPath = process.env.PATH;
  const realGit = realPath.split(path.delimiter).map((dir) => path.join(dir, "git")).find((file) => fs.existsSync(file));
  write(path.join(shims, "git"), `#!/bin/sh\ncase " $* " in *" --is-ancestor "*) exit 128 ;; esac\nexec "${realGit}" "$@"\n`);
  fs.chmodSync(path.join(shims, "git"), 0o755);
  process.env.PATH = `${shims}${path.delimiter}${realPath}`;
  try {
    report = await run(scene);
  } finally {
    process.env.PATH = realPath;
  }
  assertSteps(report, { "merge-evidence": "refused", cleanup: "not-run", "remote-branch": "not-run" });
  assert.match(step(report, "merge-evidence").summary, /local branch feature\/incomparable could not be compared with pull request #7/);
  assertKept(scene);

  scene = closedScene("session");
  report = await run(scene, { stop: async () => ({ ok: false, supported: true, warnings: [], servers: [], sessions: [{ pid: 1, ports: [], agent: "claude" }] }) });
  assertSteps(report, { servers: "refused", cleanup: "not-run" });
  assertKept(scene);
  for (const answer of [{ supported: false, warnings: ["not on this system"] }, { supported: true, unread: true, warnings: ["listener discovery failed: lsof"] }]) {
    report = await run(scene, { stop: async () => ({ ok: true, servers: [], sessions: [], ...answer }) });
    assertSteps(report, { servers: "refused", cleanup: "not-run" });
    assert.match(step(report, "servers").summary, /could not be looked up: (not on this system|listener discovery failed: lsof)/);
    assertKept(scene);
  }
  // A look that is incomplete stops no server, whether it is the first or the removal's own.
  const server = { pid: 41, ports: [3000] };
  const unseen = { ok: false, supported: true, unread: true, warnings: ["the folder of pid 42 could not be read"], sessions: [], servers: [{ ...server, result: "kept" }] };
  for (const incompleteFrom of [1, 2]) {
    scene = closedScene(`partial-${incompleteFrom}`);
    const asked = [];
    report = await run(scene, { stop: async (_path, { requireComplete = false }) => {
      asked.push(requireComplete);
      return asked.length < incompleteFrom
        ? { ok: true, supported: true, warnings: [], sessions: [], servers: [{ ...server, result: "stopped" }] }
        : unseen;
    } });
    assert.deepEqual(asked, Array(incompleteFrom).fill(true), "every stop asks for a complete look first");
    assertSteps(report, incompleteFrom === 1 ? { servers: "refused", cleanup: "not-run" } : { servers: "ok", cleanup: "refused" });
    if (incompleteFrom === 2) assert.match(step(report, "cleanup").summary, /whether an agent session is working there could not be looked up: the folder of pid 42 could not be read/);
    if (incompleteFrom === 1) assert.match(step(report, "servers").summary, /the folder of pid 42 could not be read; dev servers there were left running \(pid 41\)$/);
    assertKept(scene);
  }
  scene = closedScene("owned", { store: true });
  addPlan(scene, { id: "own12345", lifecycle: "review" });
  report = await run(scene);
  assertSteps(report, { target: "refused" });
  assertKept(scene);
  console.log("✓ A live agent session, a session lookup that cannot run, and an open plan each keep everything.");

  // A file that appears once the leftovers were moved. The second stop call is the removal's own.
  scene = closedScene("appears");
  write(path.join(scene.worktree.path, "draft.md"), "draft\n");
  let calls = 0;
  report = await run(scene, { stop: async () => {
    if (++calls === 2) write(path.join(scene.worktree.path, "new.md"), "new\n");
    return { ok: true, supported: true, warnings: [], servers: [], sessions: [] };
  } });
  assert.equal(calls, 2);
  assertSteps(report, { cleanup: "refused", "remote-branch": "not-run" });
  assert.match(step(report, "cleanup").summary, /state changed after preview.*moved 1 untracked or ignored file to .*wrapup-/);
  assert.equal(fs.readFileSync(path.join(scene.worktree.path, "new.md"), "utf8"), "new\n");
  assertKept(scene);
  console.log("✓ A file that appears after the move keeps the worktree and both branches, and the report names the scratch folder.");

  scene = closedScene("gone");
  git(scene.root, "worktree", "remove", "--force", scene.worktree.path);
  report = await run(scene);
  assertSteps(report, { cleanup: "ok", "remote-branch": "ok" });
  assertGone(scene);
  report = await run(scene);
  assertSteps(report, { cleanup: "skipped", "remote-branch": "skipped" });
  assert.equal(report.ok, true);

  // The worktree's folder was deleted by hand, so Git still has it registered on the branch.
  scene = closedScene("deleted");
  fs.rmSync(scene.worktree.path, { recursive: true });
  for (const dryRun of [true, false]) {
    report = await run(scene, { dryRun });
    assertSteps(report, { cleanup: "refused", "remote-branch": "not-run" });
    assert.match(step(report, "cleanup").summary, /its worktree's folder .* is missing, but Git still has it registered/);
    assert.deepEqual([localHas(scene), remoteHas(scene)], [true, true]);
  }
  const clear = step(report, "cleanup").summary.match(/run git (worktree remove \S+), then/)[1];
  git(scene.root, ...clear.split(" "));
  report = await run(scene);
  assertSteps(report, { cleanup: "ok", "remote-branch": "ok" });
  assertGone(scene);

  // A rebase detaches the worktree but still uses the branch.
  scene = closedScene("rebasing");
  tryGit(scene.worktree.path, "rebase", "--force-rebase", "--exec", "false", "HEAD~1");
  for (const dryRun of [true, false]) {
    report = await run(scene, { dryRun });
    assertSteps(report, { cleanup: "refused", "remote-branch": "not-run" });
    assert.match(step(report, "cleanup").summary, /kept local branch feature\/rebasing: a worktree still uses it/);
    assertKept(scene);
  }

  // The worktree goes, but Git cannot delete its branch.
  scene = closedScene("stuck");
  const refLock = path.join(scene.root, ".git/refs/heads/feature/stuck.lock");
  fs.writeFileSync(refLock, "");
  report = await run(scene);
  assertSteps(report, { cleanup: "refused", "remote-branch": "not-run" });
  assert.match(step(report, "cleanup").summary, /^removed worktree .*, but did not finish: .*branch deletion failed; run this command again/);
  assert.deepEqual([fs.existsSync(scene.worktree.path), localHas(scene), remoteHas(scene)], [false, true, true]);
  fs.rmSync(refLock);
  report = await run(scene);
  assertSteps(report, { cleanup: "ok", "remote-branch": "ok" });
  assertGone(scene);
  console.log("✓ A branch being rebased is kept, dry run included; a branch Git could not delete is reported as such, and a rerun finishes.");

  // The host's branch is ahead of the local one, and the local repo never had the newer commit.
  scene = closedScene("behind", { beforeClose: (s) => { s.head = pushFromElsewhere(s, "Applied suggestion"); } });
  report = await run(scene);
  assertSteps(report, { cleanup: "ok", "remote-branch": "ok" });
  assertGone(scene);
  console.log("✓ It also finishes with the worktree already gone, on a rerun, and when the local branch is behind the remote one.");

  await assert.rejects(() => wrapUp({ cwd: scene.root, closed: true }), /--closed needs --branch/);

  // Without the flag, a closed pull request is named with the command that cleans it up.
  scene = closedScene("unflagged");
  report = await run(scene, { closed: false });
  assertSteps(report, { "merge-evidence": "refused" });
  assert.match(step(report, "merge-evidence").summary, /pull request #7 was closed without merging/);
  assert.match(formatWrapUp(report), /alone in its shell call: roborepo delivery wrap-up --branch feature\/unflagged --closed$/);
  assert.match(formatWrapUp({ ...report, dryRun: true }), /Dry run: nothing was changed\. Next, if this work is abandoned, alone in its shell call: roborepo delivery wrap-up --branch feature\/unflagged --closed$/, "a refused dry run names it too");
  assertKept(scene);
  console.log("✓ Without --closed, a closed pull request is refused with the exact command to run.");

  // Work that is in the base with no merged pull request of its own.
  const landed = { closed: false, noMerged: true };
  scene = mergedScene("landed");
  report = await run(scene, { ...landed, status: null });
  assertSteps(report, { "merge-evidence": "ok", landing: "ok", "remote-branch": "ok", cleanup: "ok" });
  assert.match(step(report, "merge-evidence").summary, /no merged pull request .* its work is already in the base/);
  assertGone(scene);
  assert.match(formatWrapUp(report), new RegExp(`To bring the branch back: git branch feature/landed ${scene.head}`));
  git(scene.root, ...report.restoreCommand.split(" ").slice(1));
  assert.equal(git(scene.root, "rev-parse", scene.branch), scene.head, "the printed command restores the branch");
  for (const [name, options, prepare, reason] of [
    ["landed-open", { status: { number: 7, state: "open" } }, null, /pull request #7 for feature\/landed-open is still open/],
    ["landed-no-local", { status: null }, (s) => { git(s.root, "worktree", "remove", "--force", s.worktree.path); git(s.root, "branch", "-D", s.branch); }, /its local branch is gone/],
    ["landed-remote-extra", { status: null }, remoteExtra, /origin\/feature\/landed-remote-extra is at .* which the local branch does not hold/],
    ["landed-offline", { statusError: new Error("offline") }, null, /could not be asked whether one is open: offline/],
  ]) {
    scene = mergedScene(name);
    prepare?.(scene);
    report = await run(scene, { ...landed, ...options });
    assertSteps(report, { "merge-evidence": "refused", "remote-branch": "not-run", cleanup: "not-run" });
    assert.match(step(report, "merge-evidence").summary, reason);
    if (prepare !== null && name === "landed-no-local") assert.equal(remoteHas(scene), true);
    else assertKept(scene);
  }
  // A branch an agent has just made has no work of its own to find in the base.
  scene = closedScene("fresh");
  git(scene.root, "branch", "just-made", "main");
  report = await run({ ...scene, branch: "just-made" }, { ...landed, status: null });
  assertSteps(report, { "merge-evidence": "refused" });
  assert.equal(tryGit(scene.root, "rev-parse", "--verify", "--quiet", "refs/heads/just-made").status, 0);
  console.log("✓ Work already in the base is cleaned up; an open pull request, a missing local branch, newer remote work, an unreachable host, and a branch with no work of its own are refused.");

  // A long-lived branch the push guard protects is never cleaned up, whatever proves its work safe.
  process.env.ROBOREPO_PROTECTED_BRANCHES = "develop";
  for (const branch of ["develop", "master"]) {
    for (const [name, makeScene, options] of [
      ["closed", closedScene, {}],
      ["landed", mergedScene, { ...landed, status: null }],
      ["merged", mergedScene, { closed: false }],
    ]) {
      scene = makeScene(`protected-${branch}-${name}`, { branch });
      report = await run(scene, options);
      assertSteps(report, { target: "refused", "merge-evidence": "not-run", "remote-branch": "not-run", cleanup: "not-run" });
      assert.match(step(report, "target").summary, new RegExp(`^${branch} is a protected branch`));
      assertKept(scene);
      // Every scene's worktrees share one folder, named by branch.
      git(scene.root, "worktree", "remove", scene.worktree.path);
    }
  }
  delete process.env.ROBOREPO_PROTECTED_BRANCHES;
  console.log("✓ A protected branch keeps its worktree and both branches, whether its pull request closed, merged, or never existed.");

  // post-merge runs a repo's own commands, so it still needs a merged pull request.
  scene = mergedScene("post-merge", { postMerge: { schemaVersion: 1, commands: [{ name: "mark", argv: [process.execPath, "-e", "require('fs').writeFileSync('ran','')"] }] } });
  git(scene.root, "fetch", "--quiet", "origin");
  git(scene.root, "merge", "--quiet", "--ff-only", "origin/main");
  report = await postMerge({ cwd: scene.root, branch: scene.branch, deps: { forge: async () => host(scene, { noMerged: true, status: null }) } });
  assertSteps(report, { "merge-evidence": "refused" });
  assert.equal(fs.existsSync(path.join(scene.root, "ran")), false);
  report = await postMerge({ cwd: scene.root, branch: scene.branch, deps: { forge: async () => host(scene, { status: null }) } });
  assert.equal(fs.existsSync(path.join(scene.root, "ran")), true, "the same repo's commands run once its pull request merged");
  console.log("✓ post-merge still refuses landed work with no merged pull request.");
} finally {
  fixture.cleanup();
}

// A repo whose `branch` was pushed and whose pull request #7 was closed without merging:
// the origin keeps its head at refs/pull/7/head.
function closedScene(name, { store = false, beforeClose = null, branch = `feature/${name}` } = {}) {
  const root = fixture.repository(`repo-${name}`, { "README.md": "fixture\n", ".gitignore": "node_modules/\n*.local\n" }, { store });
  const scene = { root, origin: git(root, "remote", "get-url", "origin"), branch, worktree: fixture.worktree(root, branch) };
  scene.head = fixture.commit(scene.worktree.path, "Feature", { "feature.txt": `feature ${name}\n` });
  git(scene.worktree.path, "push", "--quiet", "origin", `${branch}:${branch}`);
  beforeClose?.(scene);
  git(scene.origin, "update-ref", REFERENCE, scene.head);
  return scene;
}

function pushFromElsewhere(scene, message) {
  const other = path.join(tmp, `elsewhere-${path.basename(scene.root)}`);
  git(tmp, "clone", "--quiet", "--branch", scene.branch, scene.origin, other);
  const commit = fixture.commit(other, message, { "elsewhere.txt": "yes\n" });
  git(other, "push", "--quiet", "origin", `HEAD:${scene.branch}`);
  return commit;
}

function lockWithLooseFile(scene) {
  write(path.join(scene.worktree.path, "keep.md"), "keep\n");
  git(scene.root, "worktree", "lock", scene.worktree.path);
}

function remoteExtra(scene) {
  pushFromElsewhere(scene, "Pushed after closing");
}

function host(scene, { status = {}, statusError = null, checks = {}, reference = { reference: REFERENCE, commit: scene.head }, noMerged = false } = {}) {
  const base = hostFor(scene, { status: status && { number: 7, url: "https://example.test/pull/7", state: "closed", ...status } });
  return {
    ...base,
    pullRequests: {
      ...base.pullRequests,
      ...(noMerged || !scene.merge ? { findMergedPullRequests: async () => [] } : {}),
      ...(statusError ? { branchStatuses: async () => { throw statusError; } } : {}),
      pullRequestChecks: async () => ({ state: "CLOSED", head: scene.head, ...checks }),
      headReference: async () => reference,
    },
  };
}

async function run(scene, { closed = true, dryRun = false, stop = null, cwd = null, ...answers } = {}) {
  return wrapUp({
    cwd: cwd ? cwd(scene) : scene.root, branch: scene.branch, closed, dryRun,
    deps: {
      forge: async () => host(scene, answers),
      stop: stop ?? (async () => ({ ok: true, supported: true, warnings: [], servers: [], sessions: [] })),
      discover: async () => ({ instances: [] }),
      callerPids: [process.pid],
      stateRoot,
    },
  });
}

function remoteHas(scene) {
  return tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status === 0;
}

function localHas(scene) {
  return tryGit(scene.root, "rev-parse", "--verify", "--quiet", `refs/heads/${scene.branch}`).status === 0;
}

function assertGone(scene) {
  assert.deepEqual([fs.existsSync(scene.worktree.path), localHas(scene), remoteHas(scene)], [false, false, false], "worktree, local branch, and remote branch removed");
}

function assertKept(scene) {
  assert.deepEqual([fs.existsSync(scene.worktree.path), localHas(scene), remoteHas(scene)], [true, true, true], "worktree, local branch, and remote branch kept");
}

function snapshot(scene) {
  return {
    files: fs.readdirSync(scene.worktree.path, { recursive: true }).map(String).sort(),
    local: git(scene.root, "for-each-ref", "refs/heads"),
    remote: git(scene.origin, "for-each-ref"),
    scratch: fs.existsSync(path.join(stateRoot, "scratch")) ? fs.readdirSync(path.join(stateRoot, "scratch")) : [],
  };
}
