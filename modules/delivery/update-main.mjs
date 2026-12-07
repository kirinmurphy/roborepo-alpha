// Fast-forwards the local base branch (the remote's default branch unless one is named) to its
// remote tracking branch, and does nothing else. A session isolated in a linked worktree cannot run
// Git against the primary checkout itself, so this is the one narrow way it updates main after a
// pull request merges. It never switches branches, stashes, resets, or merges anything that is not a
// fast-forward: Git's own fast-forward decides whether local files are in the way, and every
// refusal leaves everything as it was and names a command the user can run instead.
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
export async function primaryCheckout(cwd) {
  const list = await gitResult(cwd, ["worktree", "list", "--porcelain", "-z"]);
  if (!list.ok) throw new Error(list.stderr || list.error || "git worktree list failed");
  const fields = list.stdout.split("\0\0")[0].split("\0");
  const worktree = fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
  if (!worktree) throw new Error("Could not read the primary checkout from git worktree list");
  if (fields.includes("bare")) throw new Error("The primary checkout is a bare repository; it has no branch to fast-forward");
  return fs.realpathSync(worktree);
}

// Any valid branch name is accepted except one Git would read as an option.
async function validBranch(cwd, branch) {
  return Boolean(branch) && !branch.startsWith("-") && (await gitResult(cwd, ["check-ref-format", `refs/heads/${branch}`])).ok;
}

// The remote's default branch, asked of the remote on every run: a fetch never refreshes the local
// `refs/remotes/<remote>/HEAD`, so after the remote renames its default branch that symref still
// names the old one.
export async function remoteDefaultBranch(primary, remote) {
  const listed = await gitResult(primary, ["-c", "protocol.ext.allow=never", "ls-remote", "--symref", "--", remote, "HEAD"], { keepAgentGitConfig: true });
  // Git's output can quote the remote URL, which can carry a token, so it is not printed.
  if (!listed.ok) throw new Error(`Could not read the default branch of remote ${remote} (exit ${listed.code ?? "unknown"}); Git's output is not printed because it can include the remote URL`);
  const ref = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(listed.stdout)?.[1] ?? "";
  const branch = ref.slice("refs/heads/".length);
  if (!await validBranch(primary, branch)) throw new Error(`Could not determine the default branch of remote ${remote}`);
  return branch;
}

async function isAncestor(cwd, ancestor, descendant) {
  const result = await gitResult(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.code === 0) return true;
  if (result.code === 1) return false;
  throw new Error(result.stderr || result.error || "git merge-base failed");
}

const shortSha = (sha) => sha?.slice(0, 12) ?? null;

// Only Git's refusal lines are kept: its other fetch diagnostics can quote the remote URL.
function fetchRefusal(stderr) {
  const lines = String(stderr || "").split("\n").map((line) => line.trim())
    .filter((line) => /refusing to fetch|non-fast-forward|\[rejected\]|checked out at/i.test(line));
  return lines.join("; ") || "Git refused the update; its output is not printed because it can include the remote URL";
}

// Returns a report for every outcome: `updated`, `up-to-date`, or `refused` (with `reason` and
// `command`). Throws only when the repository or remote cannot be read. `base` names the branch to
// update; it defaults to the remote's default branch.
export async function updateMain(cwd, remote = "origin", { base = null } = {}) {
  const checkout = await primaryCheckout(cwd);
  if (base !== null && !await validBranch(checkout, base)) throw new Error(`Not a valid branch name: ${JSON.stringify(base)}`);
  await fetchTrackingRefs(checkout, remote);
  const branch = base ?? await remoteDefaultBranch(checkout, remote);
  const upstream = `${remote}/${branch}`;
  const tracking = await gitResult(checkout, ["rev-parse", "--verify", "--quiet", `refs/remotes/${upstream}^{commit}`]);
  if (!tracking.ok) throw new Error(`Remote ${remote} has no branch ${branch}`);
  const target = tracking.stdout.trim();
  const report = { checkout, branch, remote, upstream, before: null, after: null };
  const sh = (...args) => ["git", "-C", checkout, ...args].map(shellQuote).join(" ");
  const refuse = (reason, command) => ({ ...report, ok: false, status: "refused", reason, command });

  const head = await gitResult(checkout, ["symbolic-ref", "--quiet", "HEAD"]);
  if (head.code !== 0 && head.code !== 1) throw new Error(head.stderr || head.error || "git symbolic-ref failed");
  const checkedOut = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
  const local = await gitResult(checkout, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  const before = local.ok ? local.stdout.trim() : null;
  report.before = before;
  report.after = before;

  if (before && (before === target || await isAncestor(checkout, target, before))) {
    const ahead = Number(await git(checkout, ["rev-list", "--count", `${target}..${before}`]));
    return { ...report, ok: true, status: "up-to-date", ahead };
  }
  if (before && !await isAncestor(checkout, before, target)) {
    return refuse(`Local ${branch} has diverged from ${upstream}, so updating it is not a fast-forward; compare the commits, then rebase or merge yourself`,
      sh("log", "--oneline", "--left-right", `${branch}...${upstream}`));
  }

  // A base another worktree has checked out is fast-forwarded there, under the same guards as the
  // primary checkout; `fetch base:base` would be refused for it.
  const holder = checkedOut === branch ? checkout : await worktreeHolding(checkout, branch);
  if (!holder) {
    // With the branch checked out nowhere, `fetch <remote> <branch>:<branch>` updates it without
    // touching any files. Git refuses it when the update is not a fast-forward, and when another
    // worktree has the branch checked out.
    const fetched = await gitResult(checkout, [
      "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "protocol.ext.allow=never",
      "fetch", "--no-tags", "--no-recurse-submodules", "--refmap=", "--", remote, `refs/heads/${branch}:refs/heads/${branch}`,
    ], { keepAgentGitConfig: true });
    if (!fetched.ok) return refuse(`Git refused to update ${branch}: ${fetchRefusal(fetched.stderr)}`, sh("worktree", "list"));
    const after = await git(checkout, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
    return { ...report, ok: true, status: "updated", after };
  }

  // `--ff-only` makes Git refuse anything but a fast-forward, and Git refuses it when an incoming
  // commit would overwrite an uncommitted or untracked local file. `--no-overwrite-ignore` adds
  // ignored files to what Git protects.
  const inHolder = (...args) => ["git", "-C", holder, ...args].map(shellQuote).join(" ");
  const merged = await gitResult(holder, ["merge", "--ff-only", "--no-overwrite-ignore", "--quiet", target]);
  if (!merged.ok) {
    // A plain pull would overwrite the files this refusal protects, so the command shown only lists
    // what is in the way; Git's message names the paths.
    return refuse(`Git refused the fast-forward in ${holder}: ${merged.stderr.trim() || `exit ${merged.code}`}`, inHolder("status", "--ignored", "--short"));
  }
  // Git merges into whatever HEAD names when it runs, so a branch switch after the reads above would
  // move that branch instead. This cannot prevent that race, only report it: name what moved rather
  // than claiming the base branch was updated.
  const nowHead = await gitResult(holder, ["symbolic-ref", "--quiet", "HEAD"]);
  const moved = nowHead.ok ? nowHead.stdout.trim().replace(/^refs\/heads\//, "") : "a detached HEAD";
  const after = await git(checkout, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  if (moved !== branch || after !== target) {
    throw new Error(`The checkout ${holder} changed during the fast-forward: HEAD names ${moved}, and ${branch} is at ${shortSha(after)}, expected ${shortSha(target)}. See what moved with: ${inHolder("reflog", "-n", "5", nowHead.ok ? moved : "HEAD")}`);
  }
  return { ...report, ok: true, status: "updated", after, ...(holder !== checkout ? { updatedIn: holder } : {}) };
}

// The linked worktree that has `branch` checked out, or null.
async function worktreeHolding(checkout, branch) {
  const listed = await git(checkout, ["worktree", "list", "--porcelain"]);
  for (const block of listed.split("\n\n")) {
    const fields = block.split("\n");
    if (fields.includes(`branch refs/heads/${branch}`) && !fields.some((field) => field.startsWith("prunable"))) {
      return fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length) ?? null;
    }
  }
  return null;
}

export function formatUpdateMain(report) {
  const where = `${report.branch} in ${report.updatedIn ?? report.checkout}`;
  if (report.status === "updated") {
    return `Fast-forwarded ${where} from ${report.before ? shortSha(report.before) : "(none)"} to ${shortSha(report.after)} (${report.upstream})`;
  }
  if (report.status === "up-to-date") {
    const ahead = report.ahead > 0 ? `; it is ${report.ahead} commit${report.ahead === 1 ? "" : "s"} ahead of ${report.upstream}` : "";
    return `${where} is already up to date at ${shortSha(report.before)}${ahead}`;
  }
  return `Refused: ${report.reason}. Nothing changed.\nRun yourself: ${report.command}`;
}
