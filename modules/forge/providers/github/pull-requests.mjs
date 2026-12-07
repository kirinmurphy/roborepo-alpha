// The GitHub provider's `repository` and `pull-requests` capabilities: which remote URLs are GitHub
// repos, and the pull request calls `roborepo delivery` makes. Every call names its repo as
// `github.com/<owner>/<name>`, so GH_HOST cannot send it to another instance. The answers keep gh's
// field names, which the contract (modules/forge/contract.mjs) documents as the shared shape.
import { normalizeGitRemote } from "../../../repositories/identity.mjs";
import { describeGhFailure, githubClient, runGh } from "./client.mjs";

// Only the transports agents' Git is routed through: HTTPS, and SSH, which the package rewrites.
const GITHUB_TRANSPORT = /^(?:https:\/\/github\.com\/|ssh:\/\/(?:git@)?github\.com\/|git@github\.com:)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;

// `{ host, repo }` (repo as `owner/name`, lowercased) for one GitHub repository URL; null for
// anything else, including a value holding several URLs.
function parseRemote(url) {
  const value = String(url ?? "");
  if (value.includes("\n") || !GITHUB_TRANSPORT.test(value)) return null;
  const id = normalizeGitRemote(value)?.toLowerCase() || "";
  const match = /^git:(github\.com)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(id);
  return match ? { host: match[1], repo: match[2] } : null;
}

export const githubRepository = {
  parseRemote,
  repository: (context, repo) => githubClient.repository(context, repo),
};

const json = async (cwd, args) => JSON.parse(await runGh(cwd, args));

const REPOSITORY_ID = "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }";
// One atomic ref update: GitHub deletes the branch only while it still points at `before`.
const DELETE_REF_AT = "mutation($id: ID!, $ref: GitRefname!, $before: GitObjectID!, $after: GitObjectID!) { updateRefs(input: { repositoryId: $id, refUpdates: [{ name: $ref, beforeOid: $before, afterOid: $after }] }) { clientMutationId } }";

// Deletes `branch` only while it is at `expectedOid`. GitHub answers a refused update, whether the
// branch moved or is already gone, with the same generic GraphQL error, so after a refusal the
// branch is read to say which; the delete itself never runs on a branch that moved.
async function deleteBranchAt(cwd, host, owner, name, branch, encoded, expectedOid) {
  const id = (await json(cwd, ["api", "graphql", "--hostname", host, "-f", `query=${REPOSITORY_ID}`, "-f", `owner=${owner}`, "-f", `name=${name}`]))?.data?.repository?.id;
  if (!id) throw new Error(`GitHub did not return an id for ${owner}/${name}`);
  try {
    await runGh(cwd, ["api", "graphql", "--hostname", host, "-f", `query=${DELETE_REF_AT}`, "-f", `id=${id}`,
      "-f", `ref=refs/heads/${branch}`, "-f", `before=${expectedOid}`, "-f", `after=${"0".repeat(expectedOid.length)}`]);
    return "deleted";
  } catch (error) {
    let current;
    try {
      current = (await json(cwd, ["api", "--hostname", host, `repos/${owner}/${name}/git/ref/heads/${encoded}`]))?.object?.sha ?? null;
    } catch (readError) {
      const described = describeGhFailure(readError);
      if (described.kind === "http" && described.status === 404) return "already-gone";
      throw describeGhFailure(error);
    }
    if (current && current !== expectedOid) return "moved";
    throw describeGhFailure(error);
  }
}

// `repo` is `github.com/<owner>/<name>`.
export const githubPullRequests = {
  repositoryUrl: (repo) => `https://${repo}`,
  pullRequestUrl: (repo, number) => `https://${repo}/pull/${number}`,
  checkRunUrl: (repo, id) => `https://${repo}/actions/runs/${id}`,

  async repositoryInfo(cwd, repo) {
    const info = await json(cwd, ["repo", "view", repo, "--json", "defaultBranchRef,nameWithOwner,url"]);
    return { url: info.url, fullName: info.nameWithOwner, defaultBranch: info.defaultBranchRef?.name ?? null };
  },
  findPullRequests: (cwd, repo, branch) => json(cwd, [
    "pr", "list", "--repo", repo, "--head", branch, "--state", "open",
    "--json", "number,headRefName,headRefOid,baseRefName,isCrossRepository,state,url",
  ]),
  async checkRun(cwd, repo, id) {
    const run = await json(cwd, ["run", "view", id, "--repo", repo, "--json", "databaseId,headBranch,headSha,status,conclusion,url"]);
    return { id: run.databaseId, headBranch: run.headBranch, headSha: run.headSha, status: run.status, conclusion: run.conclusion, url: run.url };
  },
  editBody: (cwd, repo, number, body) => runGh(cwd, ["pr", "edit", String(number), "--repo", repo, "--body-file", "-"], body),
  markReady: (cwd, repo, number) => runGh(cwd, ["pr", "ready", String(number), "--repo", repo]),
  rerunFailedChecks: (cwd, repo, id) => runGh(cwd, ["run", "rerun", id, "--repo", repo, "--failed"]),
  async readConversation(cwd, repo, number) {
    const view = await json(cwd, ["pr", "view", String(number), "--repo", repo, "--json", "comments,commits,createdAt"]);
    return {
      createdAt: view.createdAt,
      commits: (view.commits || []).map((commit) => ({ oid: commit.oid, committedAt: commit.committedDate })),
      // gh reports an app's login without its "[bot]" suffix (coderabbitai).
      comments: (view.comments || []).map((comment) => ({
        author: comment.author?.login ?? null,
        body: comment.body ?? "",
        createdAt: comment.createdAt,
        viewerDidAuthor: comment.viewerDidAuthor === true,
      })),
    };
  },
  comment: (cwd, repo, number, body) => runGh(cwd, ["pr", "comment", String(number), "--repo", repo, "--body-file", "-"], body),
  findMergedPullRequests: (cwd, repo, branch) => json(cwd, [
    "pr", "list", "--repo", repo, "--head", branch, "--state", "merged",
    "--json", "number,headRefName,headRefOid,baseRefName,isCrossRepository,state,url,mergeCommit,mergedAt",
  ]),
  async commitCheckRuns(cwd, repo, sha) {
    const runs = await json(cwd, ["run", "list", "--repo", repo, "--commit", sha, "--limit", "100",
      "--json", "databaseId,name,headBranch,headSha,status,conclusion,url"]);
    return runs.map((run) => ({ id: run.databaseId, name: run.name, headBranch: run.headBranch, headSha: run.headSha, status: run.status, conclusion: run.conclusion, url: run.url }));
  },
  async deleteBranch(cwd, repo, branch, { expectedOid = null } = {}) {
    const [host, owner, name] = repo.split("/");
    const ref = branch.split("/").map(encodeURIComponent).join("/");
    if (expectedOid) return deleteBranchAt(cwd, host, owner, name, branch, ref, expectedOid);
    try {
      await runGh(cwd, ["api", "--hostname", host, "--method", "DELETE", `repos/${owner}/${name}/git/refs/heads/${ref}`]);
      return "deleted";
    } catch (error) {
      // GitHub answers 422 "Reference does not exist" for a branch that is already gone.
      const described = describeGhFailure(error);
      if (described.kind === "http" && described.status === 422 && /reference does not exist/i.test(described.message)) return "already-gone";
      throw described;
    }
  },
};
