// How GitHub reports CI for one commit: its checks, one job's log, one run's jobs, and which of them
// GitHub itself stopped. Part of the GitHub provider's `pull-requests` capability; the shapes returned are the ones
// modules/forge/contract.mjs documents.
import { GitHubError, describeGhFailure, graphql, restJson, runGh, unreadable } from "./client.mjs";

const CHECK_FIELDS = `pageInfo { hasNextPage endCursor } nodes { __typename
  ... on CheckRun { databaseId name status conclusion startedAt detailsUrl checkSuite { workflowRun { databaseId event workflow { name } } } }
  ... on StatusContext { context state createdAt targetUrl } }`;
// The pull request's state and its head commit's checks in one answer.
const PULL_REQUEST_CHECKS = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  state headRefOid baseRefName mergeable commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { ${CHECK_FIELDS} } } } } } } } }`;
const COMMIT_CHECKS = `query($owner: String!, $name: String!, $sha: GitObjectID!, $after: String) { repository(owner: $owner, name: $name) {
  object(oid: $sha) { ... on Commit { statusCheckRollup { contexts(first: 100, after: $after) { ${CHECK_FIELDS} } } } } } }`;

const CONCLUSION_OUTCOMES = { SUCCESS: "succeeded", SKIPPED: "skipped", NEUTRAL: "skipped" };
const STATUS_OUTCOMES = { SUCCESS: "succeeded", PENDING: "running", EXPECTED: "running" };
const MERGEABLE = { MERGEABLE: "mergeable", CONFLICTING: "conflicting" };

// A job log can run to tens of megabytes, far past runGh's usual limit.
const LOG_MAX_BYTES = 64 * 1024 * 1024;
const MAX_PAGES = 20;

// One entry of GitHub's check list in the shared shape. A conclusion or state this does not know
// counts as failed, so a new one can never read as green.
export function githubCheck(node) {
  if (node.__typename === "StatusContext") {
    const outcome = STATUS_OUTCOMES[node.state] ?? "failed";
    return {
      name: node.context, workflow: null, event: null, outcome, conclusion: outcome === "running" ? null : String(node.state).toLowerCase(),
      url: node.targetUrl || null, runId: null, jobId: null, startedAt: node.createdAt ?? null,
    };
  }
  const run = node.checkSuite?.workflowRun ?? null;
  const completed = node.status === "COMPLETED";
  return {
    name: node.name, workflow: run?.workflow?.name ?? null, event: run?.event ?? null,
    outcome: completed ? CONCLUSION_OUTCOMES[node.conclusion] ?? "failed" : "running",
    conclusion: completed ? String(node.conclusion).toLowerCase() : null,
    url: node.detailsUrl || null,
    // Only a check from a workflow run is a job; another app's check has an id of a different kind.
    runId: run ? String(run.databaseId) : null, jobId: run ? String(node.databaseId) : null,
    startedAt: node.startedAt ?? null,
  };
}

async function repositoryQuery(cwd, repo, query, variables, options) {
  const [host, owner, name] = repo.split("/");
  const found = (await graphql(cwd, host, query, { owner, name, ...variables }, options))?.repository;
  if (!found) throw unreadable();
  return found;
}

// Every check after `after`, or all of them when it is null.
async function checkPages(cwd, repo, sha, after, options) {
  const checks = [];
  let cursor = after;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const contexts = (await repositoryQuery(cwd, repo, COMMIT_CHECKS, { sha, after: cursor }, options)).object?.statusCheckRollup?.contexts;
    checks.push(...(contexts?.nodes ?? []).map(githubCheck));
    if (!contexts?.pageInfo?.hasNextPage) return checks;
    cursor = contexts.pageInfo.endCursor;
  }
  // Part of a list could hide a failure, so it is never returned as the whole.
  throw new GitHubError("unavailable", "GitHub lists more checks on this commit than RoboRepo reads");
}

export const githubCommitChecks = (cwd, repo, sha, options = {}) => checkPages(cwd, repo, sha, null, options);

export async function githubPullRequestChecks(cwd, repo, number, options = {}) {
  const pr = (await repositoryQuery(cwd, repo, PULL_REQUEST_CHECKS, { number }, options)).pullRequest;
  if (!pr) throw unreadable();
  const commit = pr.commits?.nodes?.[0]?.commit;
  // Just after a push the two can name different commits; those checks are not the head's.
  const contexts = commit?.oid === pr.headRefOid ? commit?.statusCheckRollup?.contexts : null;
  const checks = (contexts?.nodes ?? []).map(githubCheck);
  if (contexts?.pageInfo?.hasNextPage) checks.push(...await checkPages(cwd, repo, pr.headRefOid, contexts.pageInfo.endCursor, options));
  return { state: pr.state, head: pr.headRefOid, base: pr.baseRefName, mergeable: MERGEABLE[pr.mergeable] ?? "unknown", checks };
}

// A response holding terminal escape sequences, as any coloured log does, is refused by newer gh
// versions without this flag, and the flag is an error to older ones.
const ALLOW_ESCAPES = "--allow-escape-sequences";

// GitHub runs each job's clean-up steps after the failing one, so the last lines of the raw log are
// about the clean-up. The text ends at the last error instead, where the log marks one. Each line
// loses its timestamp, and colour codes are removed.
export async function githubJobLog(cwd, repo, jobId, options = {}) {
  const [host, owner, name] = repo.split("/");
  const read = (flags) => runGh(cwd, ["api", "--hostname", host, ...flags, `repos/${owner}/${name}/actions/jobs/${jobId}/logs`], "", { ...options, maxBuffer: LOG_MAX_BYTES });
  let text;
  try {
    text = await read([ALLOW_ESCAPES]).catch((error) => {
      if (/unknown flag/i.test(String(error?.stderr))) return read([]);
      throw error;
    });
  } catch (error) {
    throw describeGhFailure(error);
  }
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ""));
  const lastError = lines.findLastIndex((line) => line.startsWith("##[error]"));
  return (lastError < 0 ? lines : lines.slice(0, lastError + 1)).join("\n").trimEnd();
}

// Reads every page of one of the repo's REST lists. `endpoint` ends in `?` or `&`.
function listReader(cwd, repo, options) {
  const [host, owner, name] = repo.split("/");
  return async (endpoint, entriesOf) => {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const entries = entriesOf(await restJson(cwd, host, `repos/${owner}/${name}/${endpoint}per_page=100&page=${page}`, options));
      all.push(...entries);
      if (entries.length < 100) return all;
    }
    throw new GitHubError("unavailable", "GitHub lists more entries for this run than RoboRepo reads");
  };
}

const latestJobs = (readAll, runId) => readAll(`actions/runs/${runId}/jobs?filter=latest&`, (found) => found.jobs ?? []);

const everStarted = (job) => Boolean(job.runner_id) || (job.steps ?? []).length > 0;

// GitHub concludes a job it found no machine for as `cancelled` and its run as `failure`. Such a job
// has no runner and no steps.
export async function githubRunJobs(cwd, repo, runId, options = {}) {
  const jobs = await latestJobs(listReader(cwd, repo, options), runId);
  return jobs.map((job) => ({
    name: job.name,
    outcome: job.status === "completed" ? CONCLUSION_OUTCOMES[String(job.conclusion).toUpperCase()] ?? "failed" : "running",
    started: everStarted(job),
  }));
}

// GitHub concludes a job that hit `timeout-minutes`, and one it found no machine for, as `cancelled`.
// Only the job's annotation tells these from a job a person or a newer push stopped: one stopped while
// it was still queued has no runner and no steps either.
const TIME_LIMIT = /has exceeded the maximum execution time/i;
const NO_MACHINE = /was not acquired by Runner/i;

export async function githubStoppedJobs(cwd, repo, runId, options = {}) {
  const readAll = listReader(cwd, repo, options);
  const jobs = await latestJobs(readAll, runId);
  const stopped = jobs.filter((job) => job.conclusion === "cancelled" || job.conclusion === "timed_out");
  const timedOut = [];
  const noMachine = [];
  for (const job of stopped) {
    const annotations = job.conclusion === "timed_out" ? [] : await readAll(`check-runs/${job.id}/annotations?`, (found) => found);
    const says = (pattern) => annotations.some((entry) => pattern.test(entry.message ?? ""));
    if (job.conclusion === "timed_out" || says(TIME_LIMIT)) timedOut.push(String(job.id));
    else if (!everStarted(job) && says(NO_MACHINE)) noMachine.push(String(job.id));
  }
  return { timedOut, noMachine };
}
