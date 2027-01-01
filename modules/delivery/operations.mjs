import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { capabilityHostNames, forgeProviderById, providerForRemoteUrl } from "../forge/index.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { resolveWorktreeFolder } from "../repositories/worktree-folder.mjs";

// Delivery refuses any remote that no forge provider with pull requests parses before it reaches a
// host call; the provider that parsed the remote makes every call that follows.
// `options.providers` (here and below) is the registry's own test seam.
const pullRequestProvider = (url, options) => {
  const found = providerForRemoteUrl(url, options);
  return found?.provider.manifest.capabilities.includes("pull-requests") ? found : null;
};

async function git(cwd, args) {
  const result = await runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!result.ok) throw new Error(result.stderr || result.error || "Git operation failed");
  return result.stdout.trim();
}

// `git config` exits 1 for a missing key; callers report that as unset rather than as a command
// failure. Any other failure is a real error.
async function gitConfigValues(cwd, key) {
  const result = await runGitProcess(cwd, ["config", "--get-all", key], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (result.ok) return result.stdout.trim().split("\n").filter(Boolean);
  if (result.code === 1) return [];
  throw new Error(result.stderr || result.error || "Git operation failed");
}

async function requireConfiguredRemote(cwd, remote) {
  if (typeof remote !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(remote)) {
    throw new Error(`Expected a configured remote name, got ${describeRemoteArgument(remote)}`);
  }
  const refFormat = await runGitProcess(cwd, ["check-ref-format", `refs/remotes/${remote}/probe`], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!refFormat.ok) throw new Error(`Remote name ${JSON.stringify(remote)} is not a valid tracking-ref namespace`);
  const remotes = (await git(cwd, ["remote"])).split("\n");
  if (!remotes.includes(remote)) throw new Error(`Unknown configured remote: ${remote}`);
}

export async function fetchTrackingRefs(cwd, remote) {
  await requireConfiguredRemote(cwd, remote);
  // A remote's configured refspecs may write local branches. An empty refmap suppresses
  // those mappings, while the sole explicit destination stays inside its tracking namespace.
  const result = await runGitProcess(cwd, [
    "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "protocol.ext.allow=never",
    "fetch", "--no-tags", "--no-prune", "--no-prune-tags", "--no-recurse-submodules",
    "--refmap=", "--", remote, `+refs/heads/*:refs/remotes/${remote}/*`,
  ], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
  // Git's fetch diagnostics quote the remote URL, and a URL path can carry a token that Git's
  // own credential stripping misses, so the refusal names the remote but not Git's output.
  if (result.localRemote) throw new Error(result.error);
  if (!result.ok) {
    const reason = `Fetch from remote ${remote} failed (exit ${result.code ?? "unknown"}); Git's output is not printed because it can include the remote URL`;
    // A sandbox that keeps `.git` read-only fails the fetch with a local write error. The CLI's
    // preflight catches that before the fetch; a caller that skipped it still gets the cause, named
    // without quoting Git.
    if (/Operation not permitted|Read-only file system/.test(`${result.stderr ?? ""}${result.error ?? ""}`)) {
      throw new Error(`${reason}. Git could not write this repo's .git directory, which a sandbox causes: run the same command again outside the sandbox`);
    }
    throw new Error(reason);
  }
  return `Refreshed refs/remotes/${remote}/*`;
}

// The remote's default branch, asked of the remote on every run: a fetch never refreshes the local
// `refs/remotes/<remote>/HEAD`, so after the remote renames its default branch that symref still
// names the old one. Any valid branch name is accepted except one Git would read as an option.
export async function remoteDefaultBranch(cwd, remote) {
  const listed = await runGitProcess(cwd, ["-c", "protocol.ext.allow=never", "ls-remote", "--symref", "--", remote, "HEAD"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
  // Git's output can quote the remote URL, which can carry a token, so it is not printed.
  if (!listed.ok) throw new Error(`Could not read the default branch of remote ${remote} (exit ${listed.code ?? "unknown"}); Git's output is not printed because it can include the remote URL`);
  const ref = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(listed.stdout)?.[1] ?? "";
  const branch = ref.slice("refs/heads/".length);
  const valid = ref && !branch.startsWith("-") && (await runGitProcess(cwd, ["check-ref-format", ref], { timeoutMs: GIT_NETWORK_TIMEOUT_MS })).ok;
  if (!valid) throw new Error(`Could not determine the default branch of remote ${remote}`);
  return branch;
}

// Records the remote's default branch as `refs/remotes/<remote>/HEAD` when nothing is recorded, as
// `git clone` does. The push guard reads only that record, and asks before a push it cannot compare
// with the default branch. A recorded value is left alone. Returns false when none could be recorded.
export async function recordDefaultBranch(cwd, remote, defaultBranch = remoteDefaultBranch) {
  const head = `refs/remotes/${remote}/HEAD`;
  if ((await runGitProcess(cwd, ["symbolic-ref", "--quiet", head], { timeoutMs: GIT_NETWORK_TIMEOUT_MS })).ok) return true;
  try {
    const target = `refs/remotes/${remote}/${await defaultBranch(cwd, remote)}`;
    if (!(await refExists(cwd, target))) return false;
    return (await runGitProcess(cwd, ["symbolic-ref", head, target], { timeoutMs: GIT_NETWORK_TIMEOUT_MS })).ok;
  } catch {
    return false;
  }
}

async function refExists(cwd, ref) {
  const result = await runGitProcess(cwd, ["show-ref", "--verify", "--quiet", ref], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (result.code === 0) return true;
  if (result.code === 1) return false;
  throw new Error(result.stderr || result.error || "git show-ref failed");
}

// Creates a new branch in a new linked worktree under the repository's worktree folder, started from
// the remote's default branch with no upstream. It never reuses a branch, a remote branch, or a
// folder: deciding whether an existing worktree is safe to continue in stays with the caller.
// `sweep` cleans up the repo's other worktrees once nothing can refuse the new one, after the fetch so
// landing is checked against the current base, which it is passed as `baseRef`; it must not throw, and
// its result is `otherWorktrees`.
// Returns a report for every outcome, `created` or `refused` with a reason; throws only when the
// repository or remote cannot be read.
export async function createDeliveryWorktree(cwd, branch, { remote = "origin", stateRoot = null, sweep = null } = {}) {
  const refuse = (reason) => ({ ok: false, status: "refused", branch, remote, reason });
  if (typeof branch !== "string" || !branch || branch.startsWith("-")) return refuse(`Expected a branch name, got ${JSON.stringify(String(branch ?? ""))}`);
  const format = await runGitProcess(cwd, ["check-ref-format", "--branch", branch], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!format.ok) return refuse(`${JSON.stringify(branch)} is not a valid branch name`);
  // Shorthand such as `@{-1}` passes the format check but names another branch, which the ref checks
  // below would miss and `worktree add -b` would expand.
  if (format.stdout.trim() !== branch) return refuse(`${JSON.stringify(branch)} is shorthand for another branch; pass the branch name itself`);
  const resolved = resolveWorktreeFolder(cwd, { stateRoot });
  if (!resolved) throw new Error("This directory is not a Git checkout whose .git folder holds its repository (a submodule or a separate Git directory gets no worktree folder)");
  const target = path.join(resolved.folder, branch);
  const base = { branch, remote, folder: resolved.folder, folderSource: resolved.source, path: target };
  if (await refExists(cwd, `refs/heads/${branch}`)) return { ...base, ...refuse(`Branch ${branch} already exists locally`) };
  if (pathPresent(target)) return { ...base, ...refuse(`The folder for ${branch} already exists: ${target}`) };
  if (!staysInFolder(target, resolved.folder)) return { ...base, ...refuse(`The folder for ${branch} would resolve outside the worktree folder through a symlink`) };

  await fetchTrackingRefs(cwd, remote);
  if (await refExists(cwd, `refs/remotes/${remote}/${branch}`)) return { ...base, ...refuse(`Branch ${branch} already exists on ${remote}`) };
  const defaultBranch = await remoteDefaultBranch(cwd, remote);
  const startPoint = `${remote}/${defaultBranch}`;
  if (sweep) base.otherWorktrees = await sweep({ baseRef: `refs/remotes/${startPoint}` });
  const added = await runGitProcess(cwd, ["worktree", "add", "--quiet", "--no-track", "-b", branch, target, `refs/remotes/${startPoint}`], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!added.ok) return { ...base, ...refuse(`git worktree add failed: ${added.stderr.trim() || added.error || `exit ${added.code}`}`) };
  const adminDir = await runGitProcess(target, ["rev-parse", "--absolute-git-dir"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!adminDir.ok) throw new Error(`The worktree was created at ${target}, but its Git directory could not be read`);
  return { ...base, ok: true, status: "created", path: fs.realpathSync(target), name: path.basename(adminDir.stdout.trim()), startPoint };
}

// What `roborepo delivery worktree` prints for a worktree it created.
export const formatWorktreeCreated = (report) => `Created worktree ${report.path}\nWorktree name: ${report.name}\nBranch: ${report.branch} from ${report.startPoint}, no upstream`;
export const formatOtherWorktrees = (others) => `${others.status === "ok" ? "✓" : "–"} Other worktrees: ${others.summary}`;

// Whether `target`'s nearest existing parent inside the worktree folder still resolves inside it, so a
// symlinked parent (`<folder>/feat` linking elsewhere) cannot place `feat/new` outside the folder.
function staysInFolder(target, folder) {
  let current = path.dirname(target);
  while (current !== folder && current.startsWith(`${folder}${path.sep}`) && !pathPresent(current)) current = path.dirname(current);
  if (!pathPresent(current)) return true;
  let real;
  // A dangling symlink has no real path; refuse rather than let Git follow it.
  try { real = fs.realpathSync(current); } catch { return false; }
  return real === folder || real.startsWith(`${folder}${path.sep}`);
}

// Whether anything, a dangling symlink included, sits at `target`. `fs.existsSync` follows links.
function pathPresent(target) {
  try { fs.lstatSync(target); return true; } catch { return false; }
}

// Remote URLs and paths can carry tokens in forms no redaction pattern reliably catches, and
// refusals reach agent transcripts, so refusals name the remote and which URL failed but never
// print a URL or path.
function describeRemoteArgument(value) {
  const text = String(value);
  return /^[A-Za-z0-9._-]+$/.test(text) ? JSON.stringify(text) : "a URL, path, or other non-name value (not printed)";
}

// Names every failed condition so a refusal shows which target mismatched, not only that one did.
function refuseMismatches(summary, checks) {
  const failed = checks.filter(([ok]) => !ok).map(([, detail]) => detail);
  if (failed.length > 0) throw new Error(`${summary}: ${failed.join("; ")}`);
}

export async function localDeliveryTarget(cwd, options) {
  const symbolic = await runGitProcess(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  // `symbolic-ref --quiet` exits 1 only for a detached HEAD; anything else is a repository error.
  if (symbolic.code === 1) throw new Error("HEAD is detached; delivery needs a checked-out feature branch");
  if (!symbolic.ok) throw new Error(symbolic.stderr || symbolic.error || "Git operation failed");
  const branch = symbolic.stdout.trim();
  const head = await git(cwd, ["rev-parse", "--verify", "HEAD"]);
  const remotes = await gitConfigValues(cwd, `branch.${branch}.remote`);
  if (remotes.length !== 1) {
    throw new Error(remotes.length === 0 ? `No branch.${branch}.remote is configured` : `Multiple branch.${branch}.remote values are configured`);
  }
  const [remote] = remotes;
  await requireConfiguredRemote(cwd, remote);
  const merges = await gitConfigValues(cwd, `branch.${branch}.merge`);
  const upstream = merges.join("\n");
  if (upstream !== `refs/heads/${branch}`) {
    // The merge setting is free-form config and can hold a credentialed URL; print only a ref.
    const shown = merges.length === 0 ? "none configured"
      : merges.length > 1 ? `${merges.length} merge values`
        : /^refs\/[A-Za-z0-9._/-]+$/.test(upstream) ? upstream : "a non-ref value (not printed)";
    throw new Error(`Upstream must name the current branch: ${shown}, expected refs/heads/${branch}`);
  }
  const fetchUrls = await git(cwd, ["remote", "get-url", "--all", remote]);
  const pushUrls = await git(cwd, ["remote", "get-url", "--push", "--all", remote]);
  const fetched = pullRequestProvider(fetchUrls, options);
  const pushed = pullRequestProvider(pushUrls, options);
  const hosts = capabilityHostNames("pull-requests", options);
  refuseMismatches(`Remote ${remote} must resolve to one matching ${hosts} fetch and push repository`, [
    [Boolean(fetched), `its fetch URL is not one ${hosts} repository URL`],
    [Boolean(pushed), `its push URL is not one ${hosts} repository URL`],
    [!fetched || !pushed || (pushed.provider === fetched.provider && pushed.host === fetched.host && pushed.repo === fetched.repo),
      "its push URL names a different repository than its fetch URL"],
  ]);
  // `repo` is `<host>/<owner>/<name>`, the form every provider call pins its host with.
  const repo = `${fetched.host}/${fetched.repo}`;
  return { branch, head, remote, upstream, fetchUrls, pushUrls, repo, providerId: fetched.provider.id };
}

// What a remote's fetch URL names, as `{ repo: "<host>/<owner>/<name>", providerId }`, or null when no
// forge provider with pull requests parses it. For reads only: nothing is checked against the push URL here.
export async function remoteRepository(cwd, remote, options) {
  const urls = await runGitProcess(cwd, ["remote", "get-url", "--all", remote], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  const found = urls.ok ? pullRequestProvider(urls.stdout.trim(), options) : null;
  return found ? { repo: `${found.host}/${found.repo}`, providerId: found.provider.id } : null;
}

export const pullRequestsOf = (target, options) => forgeProviderById(target.providerId, options).adapters.pullRequests;

// Host reads can take long enough for another session to change the selected repository, so a
// write rereads the local target first.
export async function requireUnchangedTarget(cwd, target, options) {
  const current = await localDeliveryTarget(cwd, options);
  // Names only the changed keys: the target holds remote URLs, which can carry tokens.
  const changed = Object.keys(target).filter((key) => !isDeepStrictEqual(current[key], target[key]));
  if (changed.length > 0) {
    throw new Error(`Current branch, head, or upstream configuration changed during pull request validation: ${changed.join(", ")}`);
  }
}

// The host's record of the target's repository, refused unless it is the repository the remote names
// and the checked-out branch is not its default branch.
export async function currentRepositoryInfo(cwd, target, { providers } = {}) {
  const { repo, branch } = target;
  const host = pullRequestsOf(target, { providers });
  const ownerRepo = repo.slice(repo.indexOf("/") + 1);
  const repoInfo = await host.repositoryInfo(cwd, repo);
  const repositoryUrl = host.repositoryUrl(repo);
  refuseMismatches("Pull request delivery requires a feature branch in the configured repository", [
    [repoInfo.url?.toLowerCase() === repositoryUrl, `repository url is ${repoInfo.url}, expected ${repositoryUrl}`],
    [repoInfo.fullName?.toLowerCase() === ownerRepo, `repository is ${repoInfo.fullName}, expected ${ownerRepo}`],
    [Boolean(repoInfo.defaultBranch), "repository reports no default branch"],
    [repoInfo.defaultBranch !== branch, `current branch ${branch} is the default branch`],
  ]);
  return repoInfo;
}

// The one open pull request for the checked-out feature branch, refused unless its repository,
// branch, and head commit match the pushed work. With `checkHead` false the caller compares the head
// itself, as a wait does while the host catches up with a push.
export async function currentPullRequest(cwd, { providers, checkHead = true } = {}) {
  const target = await localDeliveryTarget(cwd, { providers });
  const { repo, branch, head } = target;
  const host = pullRequestsOf(target, { providers });
  await currentRepositoryInfo(cwd, target, { providers });
  const prs = await host.findPullRequests(cwd, repo, branch);
  if (!Array.isArray(prs) || prs.length !== 1) {
    throw new Error(`Expected exactly one open pull request for ${branch}, found ${Array.isArray(prs) ? prs.length : "an unreadable list"}`);
  }
  const pr = prs[0];
  refuseMismatches("Pull request does not match the current feature branch", [
    [Number.isSafeInteger(pr.number) && pr.number >= 1, `number ${pr.number} is not a valid pull request number`],
    [pr.state === "OPEN", `state is ${pr.state}, expected OPEN`],
    [pr.isCrossRepository === false, "head is in another repository"],
    [pr.headRefName === branch, `head branch is ${pr.headRefName}, expected ${branch}`],
    [!checkHead || pr.headRefOid === head, `head commit is ${pr.headRefOid}, expected pushed head ${head}`],
    [Boolean(pr.baseRefName) && pr.baseRefName !== branch, `base branch ${pr.baseRefName} must differ from ${branch}`],
    [pr.url?.toLowerCase() === host.pullRequestUrl(repo, pr.number), `url is ${pr.url}, expected ${host.pullRequestUrl(repo, pr.number)}`],
  ]);
  return { pr, target };
}

// How long a restarted run gets to show on the host as started again.
const RERUN_WAIT_MS = 60_000;
const RERUN_POLL_MS = 2_000;

// The CLI passes no options; tests pass short waits and their own `providers`. With `checkHead` false
// a body is written to a pull request the host still shows at an older commit, as it does for a
// while after a push.
export async function updatePullRequest(cwd, operation, value, { rerunWaitMs = RERUN_WAIT_MS, rerunPollMs = RERUN_POLL_MS, providers, checkHead = true } = {}) {
  if (!["pr-body", "pr-ready", "retry-ci"].includes(operation)) throw new Error(`Disallowed delivery operation: ${JSON.stringify(operation)}`);
  if (operation === "retry-ci" && (!/^[1-9][0-9]*$/.test(value || "") || !Number.isSafeInteger(Number(value)))) {
    throw new Error("Expected a numeric workflow run ID");
  }
  if (operation === "pr-body" && typeof value !== "string") throw new Error("Expected a UTF-8 pull request body");
  const { pr, target } = await currentPullRequest(cwd, { providers, checkHead: checkHead || operation !== "pr-body" });
  const { repo, branch, head } = target;
  const host = pullRequestsOf(target, { providers });
  let run;
  if (operation === "retry-ci") {
    run = await host.checkRun(cwd, repo, value);
    // A host can conclude a run that hit its time limit as cancelled. One a person stopped stays stopped.
    const timedOut = run.conclusion === "timed_out" || (run.conclusion === "cancelled" && (await host.stoppedJobs(cwd, repo, value)).timedOut.length > 0);
    const runUrl = host.checkRunUrl(repo, value);
    refuseMismatches("Workflow run must be a failed completed run for this repository and current PR head", [
      [String(run.id) === value, `run id is ${run.id}, expected ${value}`],
      [run.headBranch === branch, `run branch is ${run.headBranch}, expected ${branch}`],
      [run.headSha === head, `run commit is ${run.headSha}, expected pushed head ${head}`],
      [run.url?.toLowerCase() === runUrl, `run url is ${run.url}, expected ${runUrl}`],
      [run.status === "completed", `run status is ${run.status}, expected completed`],
      [run.conclusion === "failure" || timedOut, `run conclusion is ${run.conclusion}, expected failure or a time limit`],
    ]);
  }
  await requireUnchangedTarget(cwd, target, { providers });
  if (operation === "pr-body") {
    await host.editBody(cwd, repo, pr.number, value);
  } else if (operation === "pr-ready") {
    await host.markReady(cwd, repo, pr.number);
  } else {
    await host.rerunFailedChecks(cwd, repo, value);
    // Until the host shows the new attempt, a wait for CI would read the failure just retried.
    const deadline = Date.now() + rerunWaitMs;
    let started = false;
    while (!started && Date.now() < deadline) {
      await sleep(rerunPollMs);
      const current = await host.checkRun(cwd, repo, value).catch(() => run);
      started = current.attempt > run.attempt || current.status !== "completed";
    }
    if (!started) return `retry-ci asked for a rerun of run ${value} for ${pr.url} at ${head}, but the host has not shown it start after ${Math.round(rerunWaitMs / 1000)} s. Check the run before waiting for CI`;
  }
  return `${operation} completed for ${pr.url} at ${head}`;
}
