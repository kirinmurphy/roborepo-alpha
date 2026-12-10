// Each worktree branch's pull request and CI result, for Home's rows. Home is served from memory, so
// a request never waits on the Git host: it gets the last answer, and one that is old or lacks a
// branch starts a single background read for that repo.
import fs from "node:fs";
import os from "node:os";
import { hasForgeCapability, providerForRepositoryId } from "../../modules/forge/index.mjs";

const FRESH_MS = 60_000;
const READ_TIMEOUT_MS = 8000;

// `statusesFor(repositoryId, branches)` -> { statuses: Map by branch, refreshing }. A failed read
// keeps the last answer and waits out the same interval, so an offline machine is not retried on
// every poll. `providers` replaces the shipped list (tests).
export function createPullRequestStatuses({ now = Date.now, providers } = {}) {
  const entries = new Map();

  function statusesFor(repositoryId, branches) {
    const found = providerForRepositoryId(repositoryId, providers ? { providers } : {});
    if (!branches.length || !hasForgeCapability(found?.provider, "pull-requests")) return { statuses: new Map(), refreshing: false };
    const entry = entries.get(repositoryId) || { statuses: new Map(), asked: new Set(), at: 0, pending: false };
    entries.set(repositoryId, entry);
    const stale = now() - entry.at >= FRESH_MS || branches.some((branch) => !entry.asked.has(branch));
    if (stale && !entry.pending) void refresh(entry, found, [...new Set(branches)]);
    return { statuses: entry.statuses, refreshing: entry.pending };
  }

  async function refresh(entry, { provider, host, repo }, branches) {
    entry.pending = true;
    try {
      entry.statuses = await provider.adapters.pullRequests.branchStatuses(neutralFolder(), `${host}/${repo}`, branches, {
        // The person's own sign-in: the agent account may not see every repo Home lists.
        env: provider.adapters.agentIdentity?.userEnv() ?? null,
        timeoutMs: READ_TIMEOUT_MS,
      });
    } catch {
      // Signed out, offline, or no access: the rows keep what they last showed.
    } finally {
      entry.asked = new Set(branches);
      entry.at = now();
      entry.pending = false;
    }
  }

  return { statusesFor };
}

// Adds `pullRequest` to every linked worktree whose branch has one, and `pullRequestsRefreshing` while
// any repo is being read.
export function withPullRequests(overview, pullRequestStatuses) {
  if (!pullRequestStatuses) return overview;
  let pullRequestsRefreshing = false;
  const repositories = overview.repositories.map((repository) => {
    const runtime = repository.domains.runtime;
    const branches = (runtime.data?.checkouts || []).map(worktreeBranch).filter(Boolean);
    if (repository.fixture || !branches.length) return repository;
    const { statuses, refreshing } = pullRequestStatuses.statusesFor(repository.repositoryId, branches);
    pullRequestsRefreshing ||= refreshing;
    const checkouts = runtime.data.checkouts.map((checkout) => {
      const pullRequest = statuses.get(worktreeBranch(checkout));
      return pullRequest ? { ...checkout, pullRequest } : checkout;
    });
    return { ...repository, domains: { ...repository.domains, runtime: { ...runtime, data: { ...runtime.data, checkouts } } } };
  });
  return { ...overview, repositories, pullRequestsRefreshing };
}

const worktreeBranch = (checkout) => (checkout.isWorktree && !checkout.git?.detached && checkout.git?.branch) || null;

// The calls name their repo, so any existing folder will do; a missing one fails the spawn.
const neutralFolder = () => (fs.existsSync(os.homedir()) ? os.homedir() : os.tmpdir());
