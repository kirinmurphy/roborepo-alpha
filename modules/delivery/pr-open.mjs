// `roborepo delivery pr-open`: opens a draft pull request for a feature branch that a plain `git push`
// already published. It never pushes: the push guard is the one place that reads pushes, so this
// command only checks that the host has exactly the local head before it asks the host for a pull
// request.
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { currentRepositoryInfo, fetchTrackingRefs, localDeliveryTarget, pullRequestsOf, requireUnchangedTarget } from "./operations.mjs";
import { isProtectedBranch } from "./protected-branches.mjs";

async function gitValue(cwd, args) {
  const result = await runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  return result.ok ? result.stdout.trim() : null;
}

// The upstream must already be set, as `git push -u <remote> <branch>` sets it. Every other refusal
// from the target read keeps its own message.
async function pushedTarget(cwd, providers) {
  try {
    return await localDeliveryTarget(cwd, { providers });
  } catch (error) {
    if (/^No branch\..*\.remote is configured$/.test(error.message)) {
      throw new Error(`${error.message}: push the branch first with \`git push -u origin <branch>\`, then run pr-open`);
    }
    throw error;
  }
}

// Title: the subject of the branch's first commit. Body: every commit subject, oldest first, as a list.
async function describeCommits(cwd, range) {
  const subjects = ((await gitValue(cwd, ["log", "--reverse", "--format=%s", range])) || "").split("\n").filter(Boolean);
  return { title: subjects[0] ?? null, body: subjects.map((subject) => `- ${subject}`).join("\n") };
}

// `fetch` is the test seam for the tracking-ref refresh; tests point the remote at a synthetic host
// whose refs they set themselves.
// `expect` names the branch and commit a caller already read; a checkout that has moved since is refused.
export async function openPullRequest(cwd, { title = null, body = null, base = null, expect = null, providers, fetch = fetchTrackingRefs } = {}) {
  const target = await pushedTarget(cwd, providers);
  const { branch, head, remote, repo } = target;
  if (expect && (expect.branch !== branch || expect.head !== head)) throw new Error(`This checkout moved from ${expect.branch} at ${expect.head} to ${branch} at ${head}, so no pull request was opened. Run the command again`);
  if (await isProtectedBranch(cwd, branch, remote)) throw new Error(`Current branch ${branch} is protected; pull requests come from a feature branch`);
  const host = pullRequestsOf(target, { providers });
  const info = await currentRepositoryInfo(cwd, target, { providers });
  const into = base ?? info.defaultBranch;
  // Git's own rule for branch names; it also expands shorthand such as `@{-1}`, which the base must not be.
  if (into === branch || (await gitValue(cwd, ["check-ref-format", "--branch", into])) !== into) throw new Error(`Base branch ${JSON.stringify(into)} must be another branch name`);

  await fetch(cwd, remote);
  const pushed = await gitValue(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}^{commit}`]);
  if (!pushed) throw new Error(`${remote} has no branch ${branch}; push it first with \`git push -u ${remote} ${branch}\``);
  if (pushed !== head) throw new Error(`${remote}/${branch} is at ${pushed}, but the local head is ${head}; push the local commits first with \`git push\``);
  const baseTip = await gitValue(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${into}^{commit}`]);
  if (!baseTip) throw new Error(`${remote} has no base branch ${into}`);
  // A branch that never forked from the base, or that holds nothing beyond it, is not this base's pull request.
  if (!(await gitValue(cwd, ["merge-base", head, baseTip]))) throw new Error(`${branch} shares no history with ${remote}/${into}; pass the base it was started from with --base`);
  const ahead = Number(await gitValue(cwd, ["rev-list", "--count", `${baseTip}..${head}`]));
  if (!(ahead > 0)) throw new Error(`${branch} has no commits beyond ${remote}/${into}; there is nothing to open`);

  const open = await host.findPullRequests(cwd, repo, branch);
  if (!Array.isArray(open)) throw new Error("The host's list of open pull requests could not be read");
  if (open.length > 0) throw new Error(`${branch} already has an open pull request: ${open[0].url}. Update its body with \`roborepo delivery pr-body <file>\``);

  const described = await describeCommits(cwd, `${baseTip}..${head}`);
  const request = { head: branch, base: into, title: title ?? described.title ?? branch, body: body ?? described.body, draft: true };
  await requireUnchangedTarget(cwd, target, { providers });
  const created = await host.createPullRequest(cwd, repo, request);
  // The host opens the pull request from the branch name, so a push that landed after the check above
  // would put another commit at its head. Report what the host holds, not what was checked.
  let opened;
  try {
    opened = (await host.findPullRequests(cwd, repo, branch))?.find((pr) => pr.number === created.number);
  } catch {
    opened = undefined;
  }
  if (!opened) {
    return {
      ok: false, status: "head-unverified", number: created.number, url: created.url, branch, base: into, head, hostHead: null, draft: true,
      reason: `Opened draft pull request ${created.url}, but could not read it back from the host to check its head is ${head}. Check the pull request's commits before relying on it`,
    };
  }
  if (opened.headRefOid !== head) {
    return {
      ok: false, status: "head-mismatch", number: created.number, url: created.url, branch, base: into, head, hostHead: opened.headRefOid ?? null, draft: true,
      reason: `Opened draft pull request ${created.url}, but the host reports its head as ${opened.headRefOid ?? "unknown"}, not the checked ${head}: another push reached ${remote}/${branch}. Fetch, check what is on the branch, then update the pull request`,
    };
  }
  return { ok: true, number: created.number, url: created.url, branch, base: into, head, draft: true };
}

export const formatPullRequestOpened = (report) => `Opened draft pull request ${report.url} from ${report.branch} into ${report.base} at ${report.head}`;
