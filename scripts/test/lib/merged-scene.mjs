// Merged pull requests for the delivery checks: real Git repositories whose feature branch a host
// merged, and a fake Git host backed by the bare origin.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { planDoc } from "./plan-git-fixture.mjs";

// `fixture` is a createPlanFixture() result.
export function createMergedScenes(fixture) {
  const { tmp, git, tryGit } = fixture;

  // A repository whose `branch` (`feature/<name>` by default) has its own commit, pushed, then squash-merged into
  // origin/main from a separate clone, as a host merge would. Returns the paths and commits.
  function mergedScene(name, { store = false, postMerge = null, beforeMerge = null, fastForward = false, branch = `feature/${name}` } = {}) {
    const root = fixture.repository(`repo-${name}`, { "README.md": "fixture\n" }, { store });
    const origin = git(root, "remote", "get-url", "origin");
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

  // One merged pull request for the scene's branch, check runs as given, and branch deletion in the
  // bare origin. `onRuns` is called when CI is read, which is right after landing was proven. `jobs` are
  // the jobs of any run, and `headChecks` the checks on the pull request's head. `status` is what the host says
  // of the branch's latest pull request, merged or not.
  const hostFor = (scene, { runs = [{ id: 1, name: "check", status: "completed", conclusion: "success", url: "https://example.test/runs/1" }], onRuns = () => {}, jobs = [], headChecks = [], status = null, jobsError = null, onDelete = () => {}, deleteError = null, findError = null, runsError = null, prHead = null } = {}) => ({
    repo: "example.test/example/project",
    pullRequests: {
      findMergedPullRequests: async (_cwd, _repo, branch) => {
        if (findError) throw findError;
        return branch === scene.branch ? [{
          number: 1, headRefName: scene.branch, headRefOid: prHead ?? scene.head, baseRefName: "main", isCrossRepository: false,
          state: "MERGED", url: "https://example.test/pull/1", mergeCommit: { oid: scene.merge }, mergedAt: "2026-12-06T00:00:00Z",
        }] : [];
      },
      commitCheckRuns: async (_cwd, _repo, sha) => {
        if (runsError) throw runsError;
        onRuns();
        return runs.map((item) => ({ ...item, headSha: sha }));
      },
      runJobs: async () => {
        if (jobsError) throw jobsError;
        return jobs;
      },
      branchStatuses: async (_cwd, _repo, branches) => new Map(status && branches.includes(scene.branch) ? [[scene.branch, status]] : []),
      commitChecks: async (_cwd, _repo, sha) => (sha === scene.head ? headChecks : []),
      deleteBranch: async (_cwd, _repo, branch, { expectedOid = null } = {}) => {
        if (deleteError) throw deleteError;
        onDelete(branch, expectedOid);
        const current = tryGit(scene.origin, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
        if (current.status !== 0) return "already-gone";
        if (expectedOid && current.stdout.trim() !== expectedOid) return "moved";
        return tryGit(scene.origin, "branch", "-D", branch).status === 0 ? "deleted" : "already-gone";
      },
    },
  });

  // Commits a plan with its tasks done to the scene's plan store.
  const addPlan = (scene, { id, lifecycle, worktree = scene.worktree.name, absorbingCommit = null }) => {
    const store = fixture.storePath(scene.root);
    const file = `plans/${lifecycle}/${id}.md`;
    write(path.join(store, file), planDoc({ id, worktree, tasks: ["- [x] Build the thing."], extra: absorbingCommit ? `\n## Verification\n\n- Absorbing commit: ${absorbingCommit}\n` : "" }));
    git(store, "add", file);
    git(store, "commit", "--quiet", "-m", `${lifecycle} plan ${id}`);
  };

  return { mergedScene, hostFor, addPlan };
}

export function step(report, name) {
  return report.steps.find((row) => row.step === name);
}

export function assertSteps(report, expected) {
  const actual = Object.fromEntries(Object.keys(expected).map((name) => [name, step(report, name)?.status]));
  assert.deepEqual(actual, expected, JSON.stringify(report.steps, null, 2));
}

export function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
