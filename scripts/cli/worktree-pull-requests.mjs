// What the worktree sweep says about a kept branch's pull request: whether it is idle or was closed
// without merging, so a person can tell forgotten work from work in progress. Nothing here decides
// what the sweep removes.
import { loadSettings } from "../../modules/developer-runtime/settings.mjs";
import { hasForgeCapability, providerForRemoteUrl } from "../../modules/forge/index.mjs";
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { resolveWorktreeStaleDays } from "../../modules/repositories/worktree-state.mjs";

const READ_TIMEOUT_MS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;

// `{ statuses: Map by branch, unread, staleDays }`. Never rejects: `unread` says the host was asked and
// did not answer. A repo without a supported host has nothing to ask, which is not `unread`.
export async function readWorktreePullRequests(mainPath, branches, { stateRoot, providers }) {
  const statuses = new Map();
  let staleDays;
  try {
    staleDays = worktreeStaleDays(stateRoot);
    const remote = await runGitProcess(mainPath, ["remote", "get-url", "origin"]);
    const found = remote.ok ? providerForRemoteUrl(remote.stdout.trim(), providers ? { providers } : {}) : null;
    if (!branches.length || !hasForgeCapability(found?.provider, "pull-requests")) return { statuses, unread: false, staleDays };
    const { adapters } = found.provider;
    return {
      statuses: await adapters.pullRequests.branchStatuses(mainPath, `${found.host}/${found.repo}`, branches, {
        // The person's own sign-in, as on Home: the agent account may not see every repo.
        env: adapters.agentIdentity?.userEnv() ?? null,
        timeoutMs: READ_TIMEOUT_MS,
      }),
      unread: false,
      staleDays,
    };
  } catch {
    return { statuses, unread: true, staleDays };
  }
}

// `{ standing: "closed" | "idle" | null, days }`, where `days` counts whole days since it was closed, or
// since the last activity on the pull request or the local branch.
export function standingOf(pullRequest, { lastCommitAt = null, staleDays, now }) {
  const daysSince = (time) => Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / DAY_MS)) : null;
  if (pullRequest.state === "closed") return { standing: "closed", days: daysSince(Date.parse(pullRequest.closedAt)) };
  const updatedAt = Date.parse(pullRequest.updatedAt);
  if (!["open", "draft"].includes(pullRequest.state) || !Number.isFinite(updatedAt)) return { standing: null, days: null };
  const days = daysSince(Math.max(updatedAt, lastCommitAt ?? 0));
  return { standing: days >= staleDays ? "idle" : null, days };
}

// The part of a kept row's phrase that names an idle or closed pull request, or null.
export function pullRequestPhrase(pullRequest) {
  if (!pullRequest?.standing) return null;
  const { number, url, state, standing, days } = pullRequest;
  const age = `${days} day${days === 1 ? "" : "s"}`;
  if (standing === "closed") return `pull request #${number} closed without merging${days === null ? "" : days === 0 ? " today" : ` ${age} ago`}`;
  return `${state === "draft" ? "draft " : ""}pull request #${number} idle for ${age}, merge or close it: ${url}`;
}

function worktreeStaleDays(stateRoot) {
  const settings = loadSettings({ stateRoot });
  return resolveWorktreeStaleDays({ preference: settings?.preferences?.worktreeStaleDays, environment: process.env.ROBOREPO_WORKTREE_STALE_DAYS }).days;
}
