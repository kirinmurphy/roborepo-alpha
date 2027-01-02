// What `roborepo delivery wrap-up --closed` proves and removes: a branch whose pull request was closed
// without merging. Nothing landed, so the proof is that everything can be brought back: the host keeps
// the pull request's head under a reference that outlives the branch, and neither branch tip nor the
// worktree holds anything beyond that commit except files that are moved to scratch first.
import path from "node:path";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { applyWorktreeDiscard, inventoryDiscard, previewWorktreeDiscard } from "../repositories/worktree-discard.mjs";
import { loadRegistry, repositoryRecordFor } from "../repositories/registry.mjs";
import { checkWorktreeRemoval, isCurrentCheckout } from "../repositories/worktree-guards.mjs";
import { linkedWorktrees } from "../repositories/worktree-inventory.mjs";
import { branchIsUnoccupied, removeLandedBranch } from "../repositories/worktree-removal.mjs";
import { shellQuote } from "../../scripts/harnesses/shell-quote.mjs";
import { activeWorktreeNames, worktreeFolder } from "../../scripts/cli/worktree-policy.mjs";
import { leftoverScratchName, moveLeftovers, openLeftoverFolder } from "./leftovers.mjs";
import { git, revParse, short, worktreeFor } from "./merged-change.mjs";

const refused = (summary, evidence = {}) => ({ status: "refused", summary, evidence });
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const listed = (paths) => paths.slice(0, 20).join(", ") + (paths.length > 20 ? `, and ${paths.length - 20} more` : "");

// Checks everything `--closed` needs, in order, and names the first thing that fails. On success the
// row carries `proof`: { number, head, reference }. The caller has fetched the remote's branches.
export async function proveClosed({ primary, forge, remote, target, cwd, tip }) {
  const { branch, worktree } = target;
  if (worktree && isCurrentCheckout(worktree.path, cwd)) {
    return refused(`this command runs inside worktree ${worktree.path}, which it would remove; run it from ${primary}`);
  }
  if (!forge) return refused("the remote is not on a Git host RoboRepo can read pull requests from, so its closed pull request cannot be proven");
  let pullRequest, state, kept;
  try {
    pullRequest = (await forge.pullRequests.branchStatuses(primary, forge.repo, [branch])).get(branch) ?? null;
    if (!pullRequest) return refused(`no pull request from ${branch} was found`);
    const { number } = pullRequest;
    if (pullRequest.state === "merged") return refused(`pull request #${number} merged; run this command without --closed`, { number });
    if (pullRequest.state !== "closed") return refused(`pull request #${number} is still open; close it first if the work is abandoned`, { number });
    [state, kept] = await Promise.all([
      forge.pullRequests.pullRequestChecks(primary, forge.repo, number),
      forge.pullRequests.headReference(primary, forge.repo, number),
    ]);
  } catch (error) {
    return refused(`the Git host could not be asked for the closed pull request: ${error.message}`);
  }
  const { number, url } = pullRequest;
  const evidence = { number, url, head: state.head, tip };
  if (state.state !== "CLOSED") return refused(`pull request #${number} is ${state.state.toLowerCase()} now, not closed`, evidence);
  if (!kept) return refused(`the Git host keeps no copy of pull request #${number}'s commits once its branch is deleted, so they could not be brought back`, evidence);
  if (kept.commit !== state.head) return refused(`the host's lasting copy of pull request #${number} is at ${short(kept.commit)}, not its head ${short(state.head)}`, evidence);

  // Fetched by reference and written to no branch, so a later restore is known to work.
  const fetched = await runGitProcess(primary, [
    "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "protocol.ext.allow=never",
    "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--", remote, kept.reference,
  ], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
  // Git's output can quote the remote URL, which can carry a token, so it is not printed.
  if (!fetched.ok || await revParse(primary, state.head) !== state.head) return refused(`${kept.reference} could not be fetched from ${remote}, so pull request #${number}'s commits are not proven recoverable`, evidence);

  const remoteTip = await revParse(primary, `refs/remotes/${remote}/${branch}`);
  for (const [name, commit] of [[`local branch ${branch}`, tip], [`${remote}/${branch}`, remoteTip]]) {
    if (!commit) continue;
    const contained = await git(primary, ["merge-base", "--is-ancestor", commit, state.head]);
    if (contained.code === 0) continue;
    // Git answers 1 for "not an ancestor"; anything else is a failure to compare.
    if (contained.code !== 1) return refused(`${name} could not be compared with pull request #${number}: ${contained.error}`, { ...evidence, remoteTip });
    const extra = await git(primary, ["log", "--oneline", "--no-decorate", `${state.head}..${commit}`]);
    return refused(`${name} has commits that are not in pull request #${number}: ${listed(extra.stdout.trim().split("\n"))}`, { ...evidence, remoteTip });
  }

  if (worktree) {
    // The removal checks this again, but only after loose files have moved.
    const guard = await checkWorktreeRemoval({ worktree, kind: "confirmed", consent: true, mainPath: primary, currentPath: cwd });
    if (!guard.ok) return refused(`worktree ${worktree.path} cannot be removed: ${guard.reason}`, evidence);
    const inventory = await readInventory(worktree);
    if (inventory.error) return refused(`worktree ${worktree.path} could not be checked: ${inventory.error}`, evidence);
    if (inventory.tracked.length) return refused(`worktree ${worktree.path} has uncommitted changes to tracked files: ${listed(inventory.tracked)}`, { ...evidence, trackedPaths: inventory.tracked });
  }
  return {
    status: "ok",
    summary: `pull request #${number} was closed without merging; its commits stay on the host at ${kept.reference} (${short(state.head)})`,
    evidence: { ...evidence, reference: kept.reference },
    proof: { number, head: state.head, reference: kept.reference },
  };
}

// The worktree's paths a removal would lose. An empty folder is nothing to lose, so it is not listed.
async function readInventory(worktree) {
  try {
    return lossesIn((await inventoryDiscard(worktree.path)).groups);
  } catch (error) {
    return { error: error.message };
  }
}

function lossesIn(groups) {
  return {
    tracked: groups.tracked.map((entry) => entry.path),
    leftovers: [...groups.untracked, ...groups.ignored].filter((entry) => entry.type !== "directory").map((entry) => entry.path).sort(),
  };
}

// Removes the worktree and local branch of a proven closed pull request. Leftovers move to scratch
// first, and the discard preview, taken after the move, is what the removal is held to: anything that
// appeared since keeps the worktree and both branches.
export async function removeClosed({ primary, cwd, target, baseRef, tip, stateRoot, stop, dryRun }) {
  const { branch } = target;
  const worktree = target.worktree ? worktreeFor(primary, { name: target.worktree.name }) : null;
  if (!worktree) {
    const current = await revParse(primary, `refs/heads/${branch}`);
    if (!current) return { status: "skipped", summary: "the worktree and branch are already gone", evidence: {} };
    if (current !== tip) return refused(`kept local branch ${branch}: it moved while this command ran`);
    const missing = linkedWorktrees(path.join(primary, ".git")).find((item) => item.prunable && item.branch === branch);
    if (missing) return refused(`kept local branch ${branch}: its worktree's folder ${missing.path} is missing, but Git still has it registered; if the folder was deleted, not moved, run git worktree remove ${shellQuote(missing.path)}, then this command again`);
    if (!await branchIsUnoccupied(primary, branch)) return refused(`kept local branch ${branch}: a worktree still uses it, or Git could not say`);
    if (dryRun) return { status: "ok", summary: `would delete local branch ${branch}`, evidence: {} };
    const removed = await removeLandedBranch(primary, branch, { stateRoot, tip });
    return removed.ok ? { status: "ok", summary: `deleted local branch ${branch}`, evidence: {} } : refused(`kept local branch ${branch}: ${removed.reason}`);
  }

  const kept = `kept worktree ${worktree.path}`;
  const found = await readInventory(worktree);
  if (found.error) return refused(`${kept}: ${found.error}`);
  if (found.tracked.length) return refused(`${kept}: uncommitted changes to tracked files: ${listed(found.tracked)}`, { trackedPaths: found.tracked });
  const { leftovers } = found;
  if (dryRun) {
    const move = leftovers.length ? `move ${plural(leftovers.length, "untracked or ignored file")} to a new subfolder of scratch folder ${leftoverScratchName(worktree)} (${listed(leftovers)}), then ` : "";
    return { status: "ok", summary: `would ${move}remove worktree ${worktree.path} and branch ${branch}`, evidence: { leftovers } };
  }

  const evidence = {};
  let moved = "";
  if (leftovers.length) {
    const folder = openLeftoverFolder({ primary, worktree, stateRoot });
    evidence.leftovers = { folder, moved: [] };
    try {
      evidence.leftovers.moved = moveLeftovers(worktree.path, leftovers, folder);
    } catch (error) {
      return refused(`${kept}: a leftover file could not be moved (${error.message}); the ones moved before it are in ${folder}`, evidence);
    }
    moved = `moved ${plural(evidence.leftovers.moved.length, "untracked or ignored file")} to ${folder} (deleted 14 days after its last change)`;
  }
  const keptAfterMove = (reason) => refused(`${kept}: ${reason}${moved ? `; ${moved}` : ""}`, evidence);

  const context = {
    mainPath: primary, repositoryId: primary, worktree, stateRoot, currentPath: cwd, activePlans: () => activeWorktreeNames(primary),
    worktreeRoot: worktreeFolder(primary, repositoryRecordFor(loadRegistry({ stateRoot }), primary)),
  };
  const preview = await previewWorktreeDiscard({ ...context, scope: "all", base: baseRef });
  if (!preview.receipt) return keptAfterMove(preview.reason);
  const left = lossesIn(preview.groups);
  const remaining = [...left.tracked, ...left.leftovers];
  if (remaining.length) return keptAfterMove(`it still holds ${listed(remaining)}`);
  if (preview.target.tip !== tip || preview.target.branch !== branch) return keptAfterMove("its branch moved while this command ran");
  if (preview.warnings.length) return keptAfterMove(preview.warnings.join("; "));
  const result = await applyWorktreeDiscard({ ...context, receipt: preview.receipt, stop: async (...args) => {
    const stopped = await stop(...args);
    // A lookup that failed proves no session is absent, so it stops the removal too. The discard
    // reports a thrown reason as its own.
    if (stopped.supported === false || stopped.unread) throw new Error(`whether an agent session is working there could not be looked up: ${stopped.warnings.join("; ")}`);
    return stopped;
  } });
  if (result.outcomes?.some(({ step, ok }) => step === "checkout-removed" && ok) && result.action !== "removed") {
    return refused(`removed worktree ${worktree.path}, but did not finish: ${result.reason}; run this command again${moved ? `; ${moved}` : ""}`, evidence);
  }
  if (result.action !== "removed") return keptAfterMove(result.reason);
  const behind = result.leftoverPaths.length ? `; still in its folder: ${result.leftoverPaths.join(", ")}` : "";
  return { status: "ok", summary: `${moved ? `${moved}, then ` : ""}removed worktree ${worktree.path} and branch ${branch}${behind}`, evidence };
}
