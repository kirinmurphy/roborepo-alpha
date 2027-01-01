// The GitHub provider's `repository` and `pull-requests` capabilities: which remote URLs are GitHub
// repos, and the pull request calls `roborepo delivery` makes. Every call names its repo as
// `github.com/<owner>/<name>`, so GH_HOST cannot send it to another instance. The answers keep gh's
// field names, which the contract (modules/forge/contract.mjs) documents as the shared shape.
import { normalizeGitRemote } from "../../../repositories/identity.mjs";
import { githubCommitChecks, githubJobLog, githubPullRequestChecks, githubRunJobs, githubStoppedJobs } from "./checks.mjs";
import { describeGhFailure, githubClient, readJson, restJson, runGh } from "./client.mjs";
import { githubDefaultBranchFiles } from "./default-branch-files.mjs";
import { githubReplyToThread, githubResolveThread, githubReviewThread, githubReviewThreads } from "./review-threads.mjs";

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
  fileUrl: ({ host, repo }, ref, filePath) => `https://${host}/${repo}/blob/${encodeSegments(ref)}/${encodeSegments(filePath)}`,
  defaultBranchFiles: githubDefaultBranchFiles,
};

// Escapes each `/`-separated part on its own, so a `#` or `?` in a name stays part of the path
// instead of starting a fragment or query, while the separators stay readable.
function encodeSegments(value) {
  return String(value).split("/").map(encodeURIComponent).join("/");
}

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

const PULL_REQUEST_STATUS_FIELDS = "number title url state isDraft isCrossRepository updatedAt closedAt statusCheckRollup { state }";
const STATUS_BRANCHES_PER_QUERY = 50;
const CHECK_STATES = { SUCCESS: "success", FAILURE: "failure", ERROR: "failure", PENDING: "pending", EXPECTED: "pending" };

// One query for many branches, each under its own aliases. Open pull requests are asked for on their
// own, so one older than the ten newest is still found. Branch names travel as variables, never
// inside the query text.
function branchStatusQuery(count) {
  const indexes = Array.from({ length: count }, (_, index) => index);
  const variables = indexes.map((index) => `$b${index}: String!`).join(", ");
  const newest = (alias, index, filter = "") => `${alias}${index}: pullRequests(headRefName: $b${index}, ${filter}first: 10, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${PULL_REQUEST_STATUS_FIELDS} } }`;
  const fields = indexes.map((index) => `${newest("b", index)} ${newest("open", index, "states: OPEN, ")}`).join(" ");
  return `query($owner: String!, $name: String!, ${variables}) { repository(owner: $owner, name: $name) { ${fields} } }`;
}

// A fork's pull request can share a local branch's name, so only the repo's own branches count.
function branchPullRequest(nodes) {
  const own = (nodes || []).filter((node) => !node.isCrossRepository);
  const found = own.find((node) => node.state === "OPEN") || own[0];
  if (!found) return null;
  return {
    number: found.number,
    title: found.title,
    url: found.url,
    checksUrl: `${found.url}/checks`,
    state: found.state === "OPEN" && found.isDraft ? "draft" : found.state.toLowerCase(),
    checks: CHECK_STATES[found.statusCheckRollup?.state] ?? null,
    updatedAt: found.updatedAt ?? null,
    closedAt: found.closedAt ?? null,
  };
}

// `repo` is `github.com/<owner>/<name>`.
export const githubPullRequests = {
  repositoryUrl: (repo) => `https://${repo}`,
  pullRequestUrl: (repo, number) => `https://${repo}/pull/${number}`,
  checkRunUrl: (repo, id) => `https://${repo}/actions/runs/${id}`,

  async repositoryInfo(cwd, repo) {
    const info = await readJson(cwd, ["repo", "view", repo, "--json", "defaultBranchRef,nameWithOwner,url"]);
    return { url: info.url, fullName: info.nameWithOwner, defaultBranch: info.defaultBranchRef?.name ?? null };
  },
  async findPullRequests(cwd, repo, branch, options = {}) {
    const found = await readJson(cwd, [
      "pr", "list", "--repo", repo, "--head", branch, "--state", "open",
      "--json", "number,headRefName,headRefOid,baseRefName,isCrossRepository,state,url,author,body",
    ], options);
    return found.map((pr) => ({ ...pr, author: pr.author?.login ?? null }));
  },
  async checkRun(cwd, repo, id) {
    const run = await json(cwd, ["run", "view", id, "--repo", repo, "--json", "databaseId,headBranch,headSha,status,conclusion,url,attempt"]);
    return { id: run.databaseId, headBranch: run.headBranch, headSha: run.headSha, status: run.status, conclusion: run.conclusion, url: run.url, attempt: run.attempt };
  },
  // `gh pr create` prints the new pull request's URL; the number is read from it.
  async createPullRequest(cwd, repo, { head, base, title, body, draft }) {
    const url = (await runGh(cwd, ["pr", "create", "--repo", repo, "--head", head, "--base", base, "--title", title, "--body-file", "-",
      ...(draft ? ["--draft"] : [])], body)).trim().split("\n").at(-1);
    const number = Number(/\/pull\/([0-9]+)$/.exec(url)?.[1]);
    if (!Number.isSafeInteger(number)) throw new Error("gh did not print the new pull request's URL");
    return { number, url };
  },
  editBody: (cwd, repo, number, body) => runGh(cwd, ["pr", "edit", String(number), "--repo", repo, "--body-file", "-"], body),
  markReady: (cwd, repo, number) => runGh(cwd, ["pr", "ready", String(number), "--repo", repo]),
  rerunFailedChecks: (cwd, repo, id) => runGh(cwd, ["run", "rerun", id, "--repo", repo, "--failed"]),
  async readConversation(cwd, repo, number) {
    // The projection drops review bodies, which nothing reads and which could take a much-reviewed
    // pull request past runGh's output limit.
    // readJson, so a failure is a ForgeError that says whether GitHub was unavailable.
    const view = await readJson(cwd, ["pr", "view", String(number), "--repo", repo, "--json", "comments,commits,createdAt,reviews",
      "--jq", "{comments, commits, createdAt, reviews: [.reviews[]? | {author, commit, submittedAt}]}"]);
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
      reviews: (view.reviews || []).map((review) => ({
        author: review.author?.login ?? null,
        commit: review.commit?.oid ?? null,
        submittedAt: review.submittedAt ?? null,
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
  async branchStatuses(cwd, repo, branches, options = {}) {
    const [host, owner, name] = repo.split("/");
    const statuses = new Map();
    for (let start = 0; start < branches.length; start += STATUS_BRANCHES_PER_QUERY) {
      const batch = branches.slice(start, start + STATUS_BRANCHES_PER_QUERY);
      const args = ["api", "graphql", "--hostname", host, "-f", `query=${branchStatusQuery(batch.length)}`, "-f", `owner=${owner}`, "-f", `name=${name}`,
        ...batch.flatMap((branch, index) => ["-f", `b${index}=${branch}`])];
      const found = JSON.parse(await runGh(cwd, args, "", options)).data.repository;
      batch.forEach((branch, index) => {
        const pullRequest = branchPullRequest([...(found[`open${index}`]?.nodes ?? []), ...(found[`b${index}`]?.nodes ?? [])]);
        if (pullRequest) statuses.set(branch, pullRequest);
      });
    }
    return statuses;
  },
  async headReference(cwd, repo, number, options = {}) {
    const [host, owner, name] = repo.split("/");
    const reference = `refs/pull/${number}/head`;
    try {
      const commit = (await restJson(cwd, host, `repos/${owner}/${name}/git/ref/pull/${number}/head`, options))?.object?.sha;
      return commit ? { reference, commit } : null;
    } catch (error) {
      if (error.kind === "http" && error.status === 404) return null;
      throw error;
    }
  },
  pullRequestChecks: githubPullRequestChecks,
  commitChecks: githubCommitChecks,
  jobLog: githubJobLog,
  stoppedJobs: githubStoppedJobs,
  runJobs: githubRunJobs,
  reviewThreads: githubReviewThreads,
  reviewThread: githubReviewThread,
  replyToThread: githubReplyToThread,
  resolveThread: githubResolveThread,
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
