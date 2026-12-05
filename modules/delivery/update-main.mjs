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

// The primary checkout is the first entry `git worktree list --porcelain -z` prints (Git 2.36 or
// later). With -z each field ends in NUL and an entry ends in one more, so a path holding a newline
// stays whole.
async function primaryCheckout(cwd) {
  const list = await gitResult(cwd, ["worktree", "list", "--porcelain", "-z"]);
  if (!list.ok) throw new Error(list.stderr || list.error || "git worktree list failed");
  const fields = list.stdout.split("\0\0")[0].split("\0");
  const worktree = fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
  if (!worktree) throw new Error("Could not read the primary checkout from git worktree list");
  if (fields.includes("bare")) throw new Error("The primary checkout is a bare repository; it has no branch to fast-forward");
  return fs.realpathSync(worktree);
}

// The remote's default branch, asked of the remote on every run: a fetch never refreshes the local
// `refs/remotes/<remote>/HEAD`, so after the remote renames its default branch that symref still
// names the old one. Any valid branch name is accepted except one Git would read as an option.
async function defaultBranch(primary, remote) {
  const listed = await gitResult(primary, ["-c", "protocol.ext.allow=never", "ls-remote", "--symref", "--", remote, "HEAD"], { keepAgentGitConfig: true });
  // Git's output can quote the remote URL, which can carry a token, so it is not printed.
  if (!listed.ok) throw new Error(`Could not read the default branch of remote ${remote} (exit ${listed.code ?? "unknown"}); Git's output is not printed because it can include the remote URL`);
  const ref = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(listed.stdout)?.[1] ?? "";
  const branch = ref.slice("refs/heads/".length);
  const valid = ref && !branch.startsWith("-") && (await gitResult(primary, ["check-ref-format", ref])).ok;
  if (!valid) throw new Error(`Could not determine the default branch of remote ${remote}`);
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
  // `--no-overwrite-ignore` keeps an ignored local file that the incoming commits now track: the
  // cleanliness check above cannot see ignored files.
  const merged = await gitResult(checkout, ["merge", "--ff-only", "--no-overwrite-ignore", "--quiet", target]);
  if (!merged.ok) {
    // A plain pull would overwrite the ignored file this refusal protects, so the command shown
    // only lists what is in the way; Git's message names the paths.
    return refuse(`Git refused the fast-forward: ${merged.stderr.trim() || `exit ${merged.code}`}`, sh("status", "--ignored", "--short"));
  }
  // Git merges into whatever HEAD names when it runs, so a branch switch after the recheck above
  // would move that branch instead. This cannot prevent that race, only report it: name what moved
  // rather than claiming the default branch was updated.
  const nowHead = await gitResult(checkout, ["symbolic-ref", "--quiet", "HEAD"]);
  const moved = nowHead.ok ? nowHead.stdout.trim().replace(/^refs\/heads\//, "") : "a detached HEAD";
  const after = await git(checkout, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  if (moved !== branch || after !== target) {
    throw new Error(`The primary checkout changed during the fast-forward: HEAD names ${moved}, and ${branch} is at ${shortSha(after)}, expected ${shortSha(target)}. See what moved with: ${sh("reflog", "-n", "5", nowHead.ok ? moved : "HEAD")}`);
  }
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
