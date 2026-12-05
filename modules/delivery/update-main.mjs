// Fast-forwards the primary checkout's default branch to its remote tracking branch, and does
// nothing else. A session isolated in a linked worktree cannot run Git against the primary checkout
// itself, so this is the one narrow way it updates main after a pull request merges. It never
// switches branches, stashes, resets, or merges anything that is not a fast-forward: every other
// state is refused with nothing changed, and the refusal names a command the user can run instead.
import fs from "node:fs";
import { shellQuote } from "../../scripts/harnesses/shell-quote.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { fetchTrackingRefs } from "./operations.mjs";

async function gitResult(cwd, args, options = {}) {
  return runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS, ...options });
}

async function git(cwd, args) {
  const result = await gitResult(cwd, args);
  if (!result.ok) throw new Error(result.stderr || result.error || `git ${args[0]} failed`);
  return result.stdout.trim();
}

// The primary checkout is the first entry `git worktree list --porcelain` prints.
async function primaryCheckout(cwd) {
  const list = await git(cwd, ["worktree", "list", "--porcelain"]);
  const [entry] = list.split("\n\n");
  const worktree = /^worktree (.+)$/m.exec(entry)?.[1];
  if (!worktree) throw new Error("Could not read the primary checkout from git worktree list");
  if (/^bare$/m.test(entry)) throw new Error("The primary checkout is a bare repository; it has no branch to fast-forward");
  return fs.realpathSync(worktree);
}

// The remote's default branch: its local `refs/remotes/<remote>/HEAD` when set (a clone sets it),
// otherwise asked of the remote. Only a plain branch name is accepted.
async function defaultBranch(primary, remote) {
  const local = await gitResult(primary, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
  let ref = local.ok ? local.stdout.trim().replace(`refs/remotes/${remote}/`, "refs/heads/") : "";
  if (!ref) {
    const listed = await gitResult(primary, ["-c", "protocol.ext.allow=never", "ls-remote", "--symref", "--", remote, "HEAD"], { keepAgentGitConfig: true });
    // Git's output can quote the remote URL, which can carry a token, so it is not printed.
    if (!listed.ok) throw new Error(`Could not read the default branch of remote ${remote} (exit ${listed.code ?? "unknown"}); Git's output is not printed because it can include the remote URL`);
    ref = /^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(listed.stdout)?.[1] ?? "";
  }
  const branch = ref.replace(/^refs\/heads\//, "");
  if (!ref.startsWith("refs/heads/") || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) {
    throw new Error(`Could not determine the default branch of remote ${remote}`);
  }
  return branch;
}

async function dirtyPaths(primary) {
  const status = await git(primary, ["status", "--porcelain=v1", "--untracked-files=all", "-z"]);
  return status.split("\0").filter(Boolean).length;
}

async function isAncestor(cwd, ancestor, descendant) {
  const result = await gitResult(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.code === 0) return true;
  if (result.code === 1) return false;
  throw new Error(result.stderr || result.error || "git merge-base failed");
}

const shortSha = (sha) => sha?.slice(0, 12) ?? null;

// Returns a report for every outcome: `updated`, `up-to-date`, or `refused` (with `reason` and
// `command`). Throws only when the repository or remote cannot be read.
export async function updateMain(cwd, remote = "origin") {
  const checkout = await primaryCheckout(cwd);
  await fetchTrackingRefs(checkout, remote);
  const branch = await defaultBranch(checkout, remote);
  const upstream = `${remote}/${branch}`;
  const target = await git(checkout, ["rev-parse", "--verify", `refs/remotes/${upstream}^{commit}`]);
  const report = { checkout, branch, remote, upstream, before: null, after: null };
  const sh = (...args) => ["git", "-C", checkout, ...args].map(shellQuote).join(" ");
  const refuse = (reason, command) => ({ ...report, ok: false, status: "refused", reason, command });

  const head = await gitResult(checkout, ["symbolic-ref", "--quiet", "HEAD"]);
  if (head.code !== 0 && head.code !== 1) throw new Error(head.stderr || head.error || "git symbolic-ref failed");
  const checkedOut = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
  if (checkedOut !== branch) {
    // `fetch <remote> main:main` updates main without touching the checked-out branch, and Git
    // itself refuses it when the update is not a fast-forward.
    const what = checkedOut ? `has ${checkedOut} checked out` : "has a detached HEAD";
    return refuse(`The primary checkout ${what}, not ${branch}`, sh("fetch", remote, `${branch}:${branch}`));
  }
  const before = await git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
  report.before = before;
  report.after = before;

  const dirty = await dirtyPaths(checkout);
  if (dirty > 0) {
    return refuse(`The primary checkout has ${dirty} uncommitted or untracked path${dirty === 1 ? "" : "s"}`,
      sh("pull", "--ff-only", remote, branch));
  }
  if (before === target || await isAncestor(checkout, target, before)) {
    const ahead = Number(await git(checkout, ["rev-list", "--count", `${target}..${before}`]));
    return { ...report, ok: true, status: "up-to-date", ahead };
  }
  if (!await isAncestor(checkout, before, target)) {
    return refuse(`Local ${branch} has diverged from ${upstream}, so updating it is not a fast-forward; compare the commits, then rebase or merge yourself`,
      sh("log", "--oneline", "--left-right", `${branch}...${upstream}`));
  }

  // State reads go stale: recheck the branch and working tree immediately before the update.
  const recheck = await gitResult(checkout, ["symbolic-ref", "--quiet", "HEAD"]);
  const nowAt = await git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (recheck.stdout.trim() !== `refs/heads/${branch}` || nowAt !== before || await dirtyPaths(checkout) > 0) {
    return refuse("The primary checkout changed while it was being checked", sh("pull", "--ff-only", remote, branch));
  }
  // `--ff-only` makes Git refuse anything but a fast-forward even if the checks above were raced.
  const merged = await gitResult(checkout, ["merge", "--ff-only", "--quiet", target]);
  if (!merged.ok) {
    return refuse(`Git refused the fast-forward: ${merged.stderr.trim() || `exit ${merged.code}`}`, sh("pull", "--ff-only", remote, branch));
  }
  const after = await git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
  if (after !== target) throw new Error(`After the fast-forward ${branch} is at ${shortSha(after)}, expected ${shortSha(target)}`);
  return { ...report, ok: true, status: "updated", after };
}

export function formatUpdateMain(report) {
  const where = `${report.branch} in ${report.checkout}`;
  if (report.status === "updated") {
    return `Fast-forwarded ${where} from ${shortSha(report.before)} to ${shortSha(report.after)} (${report.upstream})`;
  }
  if (report.status === "up-to-date") {
    const ahead = report.ahead > 0 ? `; it is ${report.ahead} commit${report.ahead === 1 ? "" : "s"} ahead of ${report.upstream}` : "";
    return `${where} is already up to date at ${shortSha(report.before)}${ahead}`;
  }
  return `Refused: ${report.reason}. Nothing changed.\nRun yourself: ${report.command}`;
}
