#!/usr/bin/env node
// `roborepo delivery worktree <branch>` creates a new branch in a new worktree in the repo's worktree
// folder, from the remote's default branch with no upstream, and refuses to reuse anything.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createPlanFixture } from "./lib/plan-git-fixture.mjs";
import { ageWorktrees } from "./lib/worktree-age.mjs";

const fixture = createPlanFixture("roborepo-delivery-worktree-");
const create = (cwd, ...args) => fixture.roborepo(["delivery", "worktree", ...args, "--json"], { cwd });
const report = (result, label) => fixture.json(result, label);

try {
  const repo = fixture.repository("sample");
  const folder = fs.realpathSync(path.join(fixture.tmp, "worktree-root", "sample"));
  // The remote moves ahead of the local main, so the new branch must start from the fetched remote.
  const pusher = fixture.clone(repo, "pusher");
  const remoteHead = fixture.commit(pusher, "remote ahead", { "ahead.txt": "ahead\n" });
  fixture.git(pusher, "push", "--quiet", "origin", "main");
  fixture.git(pusher, "push", "--quiet", "origin", "main:taken-remote");

  // ---------------------------------------------------------------- creates
  const created = create(repo, "feat-a");
  const first = report(created, "create feat-a");
  assert.equal(created.status, 0, created.stderr);
  assert.equal(first.status, "created");
  assert.equal(first.path, path.join(folder, "feat-a"));
  assert.equal(first.folderSource, "plan-store");
  assert.equal(first.startPoint, "origin/main");
  assert.equal(first.name, path.basename(fixture.git(first.path, "rev-parse", "--absolute-git-dir")), "prints the Git administrative name plans start takes");
  assert.equal(fixture.git(first.path, "rev-parse", "HEAD"), remoteHead, "starts from the remote's default branch, freshly fetched");
  assert.equal(fixture.git(first.path, "branch", "--show-current"), "feat-a");
  assert.equal(fixture.tryGit(first.path, "rev-parse", "--abbrev-ref", "feat-a@{upstream}").status === 0, false, "no upstream");
  assert.equal(fixture.git(repo, "branch", "--show-current"), "main", "the primary checkout does not move");

  // ---------------------------------------------------------------- from a linked worktree too
  const second = report(create(first.path, "feat-b"), "create feat-b from a worktree");
  assert.equal(second.path, path.join(folder, "feat-b"));

  // ---------------------------------------------------------------- refuses
  const refusal = (args, label) => {
    const result = create(repo, ...args);
    assert.equal(result.status, 1, `${label}: exits 1`);
    const body = report(result, label);
    assert.equal(body.ok, false, label);
    return body;
  };
  assert.match(refusal(["feat-a"], "local branch").reason, /already exists locally/);
  assert.match(refusal(["taken-remote"], "remote branch").reason, /already exists on origin/);
  fs.mkdirSync(path.join(folder, "taken-folder"));
  assert.match(refusal(["taken-folder"], "existing folder").reason, /folder for taken-folder already exists/);
  assert.match(refusal(["bad..name"], "invalid name").reason, /not a valid branch name/);
  fixture.git(repo, "checkout", "--quiet", "-b", "previous");
  fixture.git(repo, "checkout", "--quiet", "main");
  assert.match(refusal(["@{-1}"], "branch shorthand").reason, /shorthand for another branch/);
  const elsewhere = fs.mkdtempSync(path.join(fixture.tmp, "elsewhere-"));
  fs.symlinkSync(elsewhere, path.join(folder, "linked"));
  assert.match(refusal(["linked/new"], "symlinked parent").reason, /outside the worktree folder through a symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing is created through the symlink");
  fs.symlinkSync(path.join(fixture.tmp, "gone"), path.join(folder, "dangling"));
  assert.match(refusal(["dangling"], "dangling symlink at the target").reason, /folder for dangling already exists/);
  assert.match(refusal(["dangling/new"], "dangling symlinked parent").reason, /outside the worktree folder through a symlink/);
  assert.equal(fixture.tryGit(repo, "show-ref", "--verify", "--quiet", "refs/heads/taken-folder").status, 1, "a refusal creates no branch");
  assert.match(report(create(repo, "feat-c", "nowhere"), "unknown remote").reason, /Unknown configured remote/);

  // ---------------------------------------------------------------- nested branch names
  const nested = report(create(repo, "team/feat-n"), "create a nested branch");
  assert.equal(nested.status, "created");
  assert.equal(nested.path, path.join(folder, "team", "feat-n"), "a nested name makes its parent folder inside the worktree folder");

  // ---------------------------------------------------------------- sweeps the other worktrees first
  // Each branch is merged only on the remote, two days ago, so only a sweep after the fetch sees it land.
  const landRemotely = (branch) => {
    const worktree = path.join(folder, branch);
    fixture.env.GIT_COMMITTER_DATE = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    try {
      fixture.git(repo, "worktree", "add", "--quiet", "-b", branch, worktree, "origin/main");
      fixture.commit(worktree, branch, { [`${branch}.txt`]: `${branch}\n` });
      fixture.git(pusher, "fetch", "--quiet", repo, branch);
      fixture.git(pusher, "merge", "--quiet", "--squash", "FETCH_HEAD");
      fixture.git(pusher, "commit", "--quiet", "-m", `land ${branch}`);
      fixture.git(pusher, "push", "--quiet", "origin", "main");
    } finally { delete fixture.env.GIT_COMMITTER_DATE; }
    ageWorktrees(repo);
    return worktree;
  };
  const landed = landRemotely("landed-one");
  fixture.git(repo, "branch", "landed-alone", "landed-one");
  assert.equal(refusal(["feat-a"], "refused before the sweep").otherWorktrees, undefined);
  assert.ok(fs.existsSync(landed), "a refused branch name sweeps nothing");
  const swept = report(create(repo, "feat-s"), "create after a sweep");
  assert.equal(swept.status, "created");
  assert.equal(swept.otherWorktrees.status, "ok", swept.otherWorktrees.summary);
  assert.match(swept.otherWorktrees.summary, /^removed landed-one/);
  assert.deepEqual(swept.otherWorktrees.rows.filter((row) => row.path === swept.path || row.branch === "feat-s"), [], "the sweep ran before the new worktree existed, so no row judges it");
  assert.ok(swept.otherWorktrees.rows.some((row) => row.branch === "feat-a"), "an earlier worktree does get a row, so a missing one means something");
  assert.equal(fs.existsSync(landed), false);
  assert.equal(fixture.tryGit(repo, "show-ref", "--verify", "--quiet", "refs/heads/landed-alone").status, 0, "a landed branch without a worktree is left alone");

  // A sweep that cannot run is reported and never stops the new worktree.
  if (process.platform !== "win32" && process.getuid() !== 0) {
    const kept = landRemotely("landed-two");
    const cleanupState = path.join(fixture.env.ROBOREPO_STATE_ROOT, "worktree-cleanup");
    fs.chmodSync(cleanupState, 0o555);
    try {
      const blocked = report(create(repo, "feat-blocked"), "create with a blocked sweep");
      assert.equal(blocked.status, "created");
      assert.deepEqual([blocked.otherWorktrees.status, blocked.otherWorktrees.summary], ["skipped", `not checked: cannot write ${cleanupState}`]);
      assert.ok(fs.existsSync(kept) && fs.existsSync(blocked.path));
    } finally { fs.chmodSync(cleanupState, 0o755); }
  }

  // ---------------------------------------------------------------- plain output
  const plain = fixture.roborepo(["delivery", "worktree", "feat-d"], { cwd: repo });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, new RegExp(`Created worktree ${path.join(folder, "feat-d").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(plain.stdout, /^Next: open a new session in .*feat-d and edit there/m, "the report says how to work in the new worktree");
  assert.match(plain.stdout, /Worktree name: feat-d/);
  assert.match(plain.stdout, /^✓ Other worktrees: /m);

  // ---------------------------------------------------------------- a repo without a plan store
  const plainRepo = fixture.repository("no-store", {}, { store: false });
  const noStore = report(create(plainRepo, "feat-e"), "no store");
  assert.equal(noStore.folderSource, "default");
  assert.equal(noStore.path, path.join(fs.realpathSync(fixture.env.HOME), ".worktrees", "no-store", "feat-e"));
  console.log("ok: delivery worktree");
} finally {
  fixture.cleanup();
}
