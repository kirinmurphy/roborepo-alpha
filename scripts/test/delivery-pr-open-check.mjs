#!/usr/bin/env node
// `roborepo delivery pr-open`: a draft pull request opens only for a feature branch whose pushed head
// is the local head, into a base it grew from, with no pull request open yet. It never pushes. The
// host is a synthetic provider and the remote-tracking refs stand in for what a push left.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openPullRequest } from "../../modules/delivery/pr-open.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { git, makeScene } from "./lib/delivery-scene.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-pr-open-"));
isolateGitConfig(root);
let fetches = 0;
// The refresh a real run makes; here the scene's refs already say what the host holds.
const fetch = async () => { fetches += 1; };
try {
  let count = 0;
  const fresh = (options) => {
    count += 1;
    const scene = makeScene(path.join(root, `scene-${count}`), options);
    scene.pullRequests = [];
    scene.open = (extra = {}) => openPullRequest(scene.checkout, { providers: scene.providers, fetch, ...extra });
    return scene;
  };

  const scene = fresh();
  git(scene.checkout, "commit", "-q", "--allow-empty", "-m", "Second change");
  git(scene.checkout, "update-ref", `refs/remotes/origin/${scene.branch}`, git(scene.checkout, "rev-parse", "HEAD"));
  const report = await scene.open();
  assert.deepEqual([report.ok, report.number, report.base, report.draft], [true, 161, "main", true]);
  assert.equal(scene.opened.length, 1);
  assert.deepEqual(scene.opened[0], {
    repo: "forge.example.test/example/project", head: scene.branch, base: "main", title: "Change", body: "- Change\n- Second change", draft: true,
  }, "a draft into the default branch, titled by the first commit and listing every commit");
  assert.equal(fetches, 1, "the tracking refs are refreshed before they are compared");
  // A caller that read the branch and commit earlier gets no pull request for a checkout that moved since.
  const moved = fresh();
  await assert.rejects(moved.open({ expect: { branch: "another", head: git(moved.checkout, "rev-parse", "HEAD") } }), /This checkout moved from another at .* so no pull request was opened/);
  assert.equal(moved.opened.length, 0);
  const named = fresh();
  await named.open({ title: "Guarded delivery", body: "Body text" });
  assert.deepEqual([named.opened[0].title, named.opened[0].body], ["Guarded delivery", "Body text"]);
  console.log("✓ A pushed feature branch opens one draft pull request, titled and described from its commits unless given.");

  const raced = fresh();
  raced.hostHead = "f".repeat(40);
  const mismatch = await raced.open();
  assert.deepEqual([mismatch.ok, mismatch.status, mismatch.hostHead], [false, "head-mismatch", "f".repeat(40)]);
  assert.match(mismatch.reason, /host reports its head as f{40}, not the checked [0-9a-f]{40}: another push reached origin\/feature\/ci/);
  console.log("✓ A pull request the host opened at another commit is reported as a mismatch, not success.");

  // The read-back after opening fails: the report keeps the opened pull request instead of a bare error.
  const unread = fresh();
  unread.failReadBack = true;
  const unverified = await unread.open();
  assert.deepEqual([unverified.ok, unverified.status, unverified.number, unverified.hostHead], [false, "head-unverified", 161, null]);
  assert.match(unverified.reason, /^Opened draft pull request https:\/\/\S+, but could not read it back/, "the report names the pull request it opened");
  console.log("✓ A pull request opened but not read back is reported with its link, not as a refusal.");

  // Any name Git accepts for a branch is a base, and shorthand that Git expands is not.
  const plusBase = fresh();
  git(plusBase.checkout, "update-ref", "refs/remotes/origin/release/1.0+hotfix", git(plusBase.checkout, "rev-parse", "refs/remotes/origin/main"));
  assert.equal((await plusBase.open({ base: "release/1.0+hotfix" })).base, "release/1.0+hotfix", "a base name with `+` opens");
  for (const base of ["a..b", "-main", "@{-1}"]) {
    const bad = fresh();
    await assert.rejects(bad.open({ base }), /must be another branch name/, `a base Git refuses as a branch name: ${base}`);
  }
  console.log("✓ The base follows Git's branch-name rule.");

  const refusals = [
    ["the local head is ahead of the push", (s) => git(s.checkout, "commit", "-q", "--allow-empty", "-m", "Unpushed"), {}, /is at .* but the local head is .*push the local commits first with `git push`/],
    ["the branch was never pushed", (s) => git(s.checkout, "update-ref", "-d", `refs/remotes/origin/${s.branch}`), {}, /origin has no branch feature\/ci; push it first with `git push -u origin feature\/ci`/],
    ["no upstream is set", (s) => git(s.checkout, "config", "--unset", `branch.${s.branch}.remote`), {}, /No branch\.feature\/ci\.remote is configured: push the branch first with `git push -u/],
    ["a pull request is already open", (s) => { s.pullRequests = [s.pullRequest()]; }, {}, /already has an open pull request: https:\/\/forge\.example\.test\/example\/project\/pull\/160\. Update its body with `roborepo delivery pr-body/],
    ["the base is not on the remote", () => {}, { base: "release" }, /origin has no base branch release/],
    ["the base is the branch itself", () => {}, { base: "feature/ci" }, /Base branch "feature\/ci" must be another branch name/],
    ["the base shares no history", (s) => {
      const orphan = git(s.checkout, "commit-tree", "-m", "Elsewhere", git(s.checkout, "write-tree"));
      git(s.checkout, "update-ref", "refs/remotes/origin/elsewhere", orphan);
    }, { base: "elsewhere" }, /shares no history with origin\/elsewhere/],
    ["nothing is ahead of the base", (s) => git(s.checkout, "update-ref", "refs/remotes/origin/main", s.head), {}, /has no commits beyond origin\/main; there is nothing to open/],
  ];
  for (const [label, setUp, options, pattern] of refusals) {
    const refused = fresh();
    setUp(refused);
    await assert.rejects(refused.open(options), pattern, label);
    assert.deepEqual(refused.opened, [], `${label}: nothing is opened`);
  }
  const plansBranch = fresh({ branch: "repo-plans" });
  await assert.rejects(plansBranch.open(), /Current branch repo-plans is protected/, "a protected branch never opens a pull request");
  assert.deepEqual(plansBranch.opened, []);
  const onDefault = fresh();
  git(onDefault.checkout, "switch", "-q", "main");
  git(onDefault.checkout, "config", "branch.main.remote", "origin");
  git(onDefault.checkout, "config", "branch.main.merge", "refs/heads/main");
  await assert.rejects(onDefault.open(), /Current branch main is protected/);
  console.log("✓ An unpushed or diverged head, an open pull request, a mismatched base, and a protected branch are refused, and nothing is opened.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
