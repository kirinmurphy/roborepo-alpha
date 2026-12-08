// `roborepo delivery wrap-up`: every step that follows a merged pull request, for quick changes
// (branch mode) and closed plans (plan mode), in one place. It orders steps other modules own:
//
//   target -> update main -> merge evidence -> landing -> CI -> post-merge commands
//          -> stop servers -> remote branch -> guarded cleanup (moving untracked leftovers once)
//
// A refusal in the first five steps keeps the worktree, local branch, and remote branch. A refused
// update-main or a failed post-merge command is reported and the run continues. After the servers
// step, a server still running keeps everything after it, and a cleanup guard keeps the worktree
// and local branch (the remote branch is gone by then, which is safe because landing is proven).
// Work already done reports `skipped`, so a rerun is safe.
import fs from "node:fs";
import path from "node:path";
import { forgeProviderById, providerForRemoteUrl } from "../forge/index.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { linkedWorktrees } from "../repositories/worktree-inventory.mjs";
import { inspectBranchLanding, inspectCommitLanding } from "../repositories/worktree-landed.mjs";
import { pendingBranchRetirements, removeLandedBranch } from "../repositories/worktree-removal.mjs";
import { buildRepositoryPlanSnapshot, selectRepositoryPlan } from "../plan-suite/index.mjs";
import { planLanding, recordedAbsorbingCommit } from "../plan-suite/landing-gate.mjs";
import { linkedWorktreeNamed } from "../plan-suite/plan-git.mjs";
import { stopPlanServers } from "../plan-suite/stop-servers.mjs";
import { stopCheckoutServers } from "../developer-runtime/stop.mjs";
import { scratchRoot } from "../retention/registry.mjs";
import { cleanupWorktrees } from "../../scripts/cli/worktree-cleanup.mjs";
import { activeWorktreeNames } from "../../scripts/cli/worktree-policy.mjs";
import { openScratchFolder } from "../../scripts/cli/scratch.mjs";
import { STATE_ROOT } from "../../scripts/cli/paths.mjs";
import { fetchTrackingRefs, remoteDefaultBranch } from "./operations.mjs";
import { POST_MERGE_FILE, readPostMergeCommands, runPostMergeCommands } from "./post-merge-commands.mjs";
import { primaryCheckout, updateMain } from "./update-main.mjs";

// A retry binding no record matches.
const NO_RETRY = Object.freeze({ id: null, branch: null, tip: null });

export const WRAP_UP_STEPS = Object.freeze(["target", "update-main", "merge-evidence", "landing", "ci", "post-merge", "servers", "remote-branch", "cleanup"]);
// Conclusions that mean a run found a problem. A cancelled or skipped run is reported, not refused:
// a newer push or a concurrency group cancels runs that found nothing.
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
const short = (sha) => (sha ? sha.slice(0, 12) : "(none)");

async function git(cwd, args) {
  return runGitProcess(cwd, args);
}

// The forge calls for this repo's remote: `{ pullRequests, repo }`, or null when no provider with
// pull requests serves it.
async function defaultForge({ primary, remote }) {
  const urls = await git(primary, ["remote", "get-url", "--all", remote]);
  if (!urls.ok) return null;
  const found = providerForRemoteUrl(urls.stdout.trim());
  if (!found?.provider.manifest.capabilities.includes("pull-requests")) return null;
  return { pullRequests: forgeProviderById(found.provider.id).adapters.pullRequests, repo: `${found.host}/${found.repo}` };
}

const DEFAULTS = Object.freeze({
  forge: defaultForge,
  stop: stopCheckoutServers,
  stopPlan: stopPlanServers,
  discover: undefined,
  callerPids: null,
  stateRoot: STATE_ROOT,
  onCommandStart: () => {},
});

class Report {
  constructor({ mode, dryRun }) {
    this.mode = mode;
    this.dryRun = dryRun;
    this.primary = null;
    this.target = null;
    this.steps = [];
  }

  add(step, status, summary, evidence = {}) {
    this.steps.push({ step, status, summary, evidence });
    return status;
  }

  // Every step not reached is listed as not run, so a reader sees where the run stopped.
  finish() {
    const done = new Set(this.steps.map((row) => row.step));
    for (const step of WRAP_UP_STEPS) if (!done.has(step)) this.steps.push({ step, status: "not-run", summary: "not run: an earlier step stopped the wrap-up", evidence: {} });
    this.steps.sort((a, b) => WRAP_UP_STEPS.indexOf(a.step) - WRAP_UP_STEPS.indexOf(b.step));
    const settled = this.steps.every((row) => row.status === "ok" || row.status === "skipped");
    return {
      ok: this.steps.every((row) => row.status !== "refused" && row.status !== "failed"),
      mode: this.mode,
      dryRun: this.dryRun,
      primary: this.primary,
      target: this.target,
      steps: this.steps,
      safeToArchive: settled && !this.dryRun,
    };
  }
}

// Options: `branch` or `plan` (neither: the current worktree's branch), `remote`, `base` (default: the
// remote's default branch), `dryRun`, and
// `deps` to replace the forge, server, and state hooks in tests.
export async function wrapUp({ cwd = process.cwd(), branch = null, plan = null, remote = "origin", base: requestedBase = null, dryRun = false, deps = {} } = {}) {
  if (branch && plan) throw new Error("Pass --branch or --plan, not both");
  const d = { ...DEFAULTS, ...deps };
  const report = new Report({ mode: plan ? "plan" : "branch", dryRun });
  const primary = await primaryCheckout(cwd);
  report.primary = primary;
  const forge = await d.forge({ primary, remote });

  // Target.
  // The remote's default branch is never a target or deleted, whatever --base names.
  const defaultBranch = await remoteDefaultBranch(primary, remote);
  const base = requestedBase ?? defaultBranch;
  const protectedBranches = new Set([defaultBranch, base]);
  const target = plan ? await planTarget(primary, cwd, plan) : await branchTarget(primary, cwd, branch);
  report.target = target.public;
  // In plan mode too: a plan whose worktree has the base branch out must not lose that branch.
  if (target.public?.branch && protectedBranches.has(target.public.branch)) {
    const which = target.public.branch === defaultBranch ? "the remote's default branch" : "the base branch";
    target.refusal = plan
      ? `the plan's worktree has ${target.public.branch} checked out, which is ${which}; it is never removed`
      : `${target.public.branch} is ${which}; name the merged branch with --branch`;
  }
  if (target.refusal) {
    report.add("target", "refused", target.refusal, target.evidence);
    return report.finish();
  }
  report.add("target", "ok", target.summary);

  // Update main. A refusal is reported, and the evidence is read from the remote branch instead.
  let baseRef = `refs/heads/${base}`;
  if (dryRun) {
    await fetchTrackingRefs(primary, remote);
    baseRef = `refs/remotes/${remote}/${base}`;
    report.add("update-main", "ok", `would fast-forward ${base} to ${remote}/${base}; this dry run reads ${remote}/${base} instead`);
  } else {
    const updated = await updateMain(primary, remote, { base });
    if (updated.ok) {
      report.add("update-main", "ok", updated.status === "updated"
        ? `fast-forwarded ${base} from ${short(updated.before)} to ${short(updated.after)}`
        : `${base} is already up to date at ${short(updated.before)}`, { before: updated.before, after: updated.after });
    } else {
      baseRef = `refs/remotes/${remote}/${base}`;
      report.add("update-main", "refused", `${updated.reason}; checked against ${remote}/${base} instead. Run yourself: ${updated.command}`, { reason: updated.reason, command: updated.command });
    }
  }
  const tip = target.branch ? await revParse(primary, `refs/heads/${target.branch}`) : null;

  // Merge evidence (branch mode): the merged pull request for this branch, into the default branch,
  // at the commit this branch holds.
  let mergedPullRequest = null;
  if (plan) {
    report.add("merge-evidence", "skipped", "plan mode: /plan-close already checked approval and landing");
  } else {
    const evidence = await mergeEvidence({ primary, forge, target, base, tip });
    if (evidence.refusal) {
      report.add("merge-evidence", "refused", evidence.refusal, evidence.details);
      return report.finish();
    }
    mergedPullRequest = evidence.pr;
    report.add("merge-evidence", "ok", `pull request #${evidence.pr.number} merged into ${base} at ${short(evidence.pr.mergeCommit?.oid)}`, { number: evidence.pr.number, url: evidence.pr.url, mergeCommit: evidence.pr.mergeCommit?.oid ?? null, head: evidence.pr.headRefOid });
  }

  // Landing.
  const landing = await proveLanding({ primary, target, baseRef, tip, mergedPullRequest });
  if (landing.status === "refused") {
    report.add("landing", "refused", landing.summary, landing.evidence);
    return report.finish();
  }
  report.add("landing", landing.status, landing.summary, landing.evidence);

  // CI on the base branch, for the merge commit or the absorbing commit.
  const ciCommit = mergedPullRequest?.mergeCommit?.oid || landing.evidence.absorbingCommit || target.recordedAbsorbingCommit || null;
  const ci = await readCi({ forge, commit: ciCommit, cwd: primary });
  if (ci.status === "refused") {
    report.add("ci", "refused", ci.summary, ci.evidence);
    return report.finish();
  }
  report.add("ci", ci.status, ci.summary, ci.evidence);

  // Repo post-merge commands, read from the fetched upstream base: a local base with unpushed
  // commits could otherwise run a command nobody merged.
  const upstreamRef = `refs/remotes/${remote}/${base}`;
  const upstreamTip = await revParse(primary, upstreamRef);
  const localTip = baseRef.startsWith("refs/heads/") ? await revParse(primary, baseRef) : null;
  const declared = await readPostMergeCommands(primary, upstreamTip ? upstreamRef : baseRef);
  if (declared.errors.length) {
    report.add("post-merge", "failed", `${POST_MERGE_FILE} is invalid, so no command ran: ${declared.errors.join("; ")}`, { errors: declared.errors });
  } else if (!declared.commands.length) {
    report.add("post-merge", "skipped", declared.found ? `${POST_MERGE_FILE} lists no commands` : `the repo has no ${POST_MERGE_FILE}`);
  } else if (!dryRun && baseRef.startsWith("refs/remotes/")) {
    // The commands run in the primary checkout, which still holds the old base when update-main was
    // refused; running them there would apply what the merge replaced.
    report.add("post-merge", "refused", `not run: ${base} was not updated, so the primary checkout still holds the files from before the merge; update ${base}, then rerun`, { commands: declared.commands });
  } else if (!dryRun && upstreamTip && localTip !== upstreamTip) {
    report.add("post-merge", "refused", `not run: local ${base} is at ${short(localTip)}, not ${remote}/${base} at ${short(upstreamTip)}, so the primary checkout's files are not the merged ${base}; push or reset the extra commits, then rerun`, { commands: declared.commands });
  } else if (!dryRun && (await git(primary, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout?.trim() !== base) {
    // update-main moves the base through `fetch base:base` when the primary checkout has another
    // branch out, so its files are that branch's, not the merged base's.
    report.add("post-merge", "refused", `not run: the primary checkout ${primary} does not have ${base} checked out, so its files are not the merged ${base}; switch it to ${base}, then rerun`, { commands: declared.commands });
  } else if (dryRun) {
    report.add("post-merge", "ok", `would run: ${declared.commands.map((command) => command.argv.join(" ")).join("; ")}`, { commands: declared.commands });
  } else {
    const results = await runPostMergeCommands(primary, declared.commands, { onStart: d.onCommandStart });
    const failed = results.filter((result) => !result.ok);
    report.add("post-merge", failed.length ? "failed" : "ok", failed.length
      ? `${failed.length} of ${results.length} command${results.length === 1 ? "" : "s"} failed: ${failed.map((result) => `${result.name} (${result.error ?? `exit ${result.exitCode}`})`).join(", ")}`
      : `ran ${results.map((result) => result.name).join(", ")}`, { results });
  }

  // Dev servers running from the worktree. One that keeps running keeps everything after it.
  const servers = await stopServers({ d, target, plan, primary, dryRun });
  report.add("servers", servers.status, servers.summary, servers.evidence);
  if (servers.status === "refused") return report.finish();

  // Remote branch.
  const deleted = await deleteRemoteBranch({ forge, primary, remote, target, base, baseRef, protectedBranches, tip, mergedHead: mergedPullRequest?.headRefOid ?? null, mergeCommit: mergedPullRequest?.mergeCommit?.oid ?? null, dryRun });
  report.add("remote-branch", deleted.status, deleted.summary, deleted.evidence);

  // A plan does not record its branch name; only its worktree does. When the remote branch was not
  // deleted, the worktree and local branch stay so a rerun still knows which branch to delete.
  if (plan && target.branch && ["failed", "refused"].includes(deleted.status)) {
    report.add("cleanup", "refused", `kept the worktree and local branch ${target.branch} because the remote branch was not deleted; a rerun needs them to know the branch name`, {});
    return report.finish();
  }

  // Guarded cleanup, with untracked leftovers moved to scratch once.
  const cleaned = await cleanUp({ d, primary, cwd, target, base, baseRef, plan, tip, landing, mergedPullRequest, dryRun });
  // Recovery copies an older cleanup kept are reviewed separately, never migrated here.
  const pending = Math.max(0, ...(cleaned.evidence.rows || []).map((row) => row?.legacyRecoveryPending || 0));
  if (pending) cleaned.summary += `; ${pending} legacy recovery cop${pending === 1 ? "y is" : "ies are"} pending review: roborepo git worktrees legacy-recovery`;
  report.add("cleanup", cleaned.status, cleaned.summary, { ...cleaned.evidence, legacyRecoveryPending: pending });
  return report.finish();
}

async function revParse(cwd, ref) {
  const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok ? result.stdout.trim() : null;
}

function worktreeFor(primary, { name = null, branch = null }) {
  return linkedWorktrees(path.join(primary, ".git"))
    .find((item) => !item.prunable && ((name && item.name === name) || (branch && item.branch === branch))) ?? null;
}

// The open plan that names `worktreeName`, by id, for the refusal; null when none can be named.
function owningPlan(primary, worktreeName) {
  try {
    const { plans } = buildRepositoryPlanSnapshot({ cwd: primary });
    return plans.find((record) => ["active", "review"].includes(record.plan.lifecycle) && record.plan.worktree === worktreeName)?.plan ?? null;
  } catch {
    return null;
  }
}

async function branchTarget(primary, cwd, requested) {
  let branch = requested;
  if (!branch) {
    const current = await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (!current.ok) return { public: { branch: null }, refusal: "the current checkout has no branch checked out; pass --branch <name>" };
    branch = current.stdout.trim();
  }
  if (branch.startsWith("-") || !(await git(primary, ["check-ref-format", `refs/heads/${branch}`])).ok) {
    return { public: { branch }, refusal: `not a valid branch name: ${JSON.stringify(branch)}` };
  }
  const worktree = worktreeFor(primary, { branch });
  const name = worktree?.name ?? branch;
  const publicTarget = { branch, worktree: worktree ? { name: worktree.name, path: worktree.path } : null };
  const primaryHead = await git(primary, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (primaryHead.ok && primaryHead.stdout.trim() === branch) {
    return { public: publicTarget, refusal: `${branch} is checked out in the primary checkout ${primary}; switch it to another branch, then rerun` };
  }
  const claims = activeWorktreeNames(primary);
  if (claims.has(name)) {
    if (claims.unreadable) return { public: publicTarget, refusal: "the plans store could not be read, so it is unknown whether a plan owns this branch; run roborepo plans init, then retry" };
    const owner = owningPlan(primary, name);
    return { public: publicTarget, refusal: `an unfinished plan${owner ? ` (${owner.id}, ${owner.relativePath})` : ""} owns worktree ${name}; wrap it up with /plan-close${owner ? ` ${owner.id}` : ""}`, evidence: { plan: owner?.id ?? null } };
  }
  return {
    public: publicTarget,
    branch,
    worktree,
    summary: worktree ? `branch ${branch} in worktree ${worktree.path}` : `branch ${branch} (its worktree is already gone)`,
  };
}

async function planTarget(primary, cwd, selector) {
  let record;
  try {
    record = selectRepositoryPlan(buildRepositoryPlanSnapshot({ cwd: primary }), selector, { cwd });
  } catch (error) {
    return { public: { plan: selector }, refusal: error.message };
  }
  const planInfo = { id: record.plan.id, path: record.plan.relativePath, lifecycle: record.plan.lifecycle };
  if (record.plan.lifecycle !== "completed") {
    return { public: { plan: planInfo }, refusal: `plan ${planInfo.id} is in ${planInfo.lifecycle}/, not completed/; /plan-close closes it before wrapping up` };
  }
  const name = record.plan.worktree || null;
  const found = name ? linkedWorktreeNamed(primary, name) : null;
  if (found?.reserved) {
    return { public: { plan: planInfo }, refusal: `plan ${planInfo.id} names the reserved plans worktree ${name}, which never implements a plan; fix its worktree field` };
  }
  const worktree = found ? worktreeFor(primary, { name }) : null;
  const markdown = fs.readFileSync(record.absolutePath, "utf8");
  return {
    public: { plan: planInfo, branch: found?.branch ?? null, worktree: worktree ? { name, path: worktree.path } : name ? { name, path: null } : null },
    record,
    markdown,
    branch: found?.branch ?? null,
    worktree,
    worktreeName: name,
    recordedAbsorbingCommit: recordedAbsorbingCommit(markdown),
    summary: !name ? `plan ${planInfo.id} was implemented on the base branch; it has no worktree`
      : worktree ? `plan ${planInfo.id}, worktree ${name} on branch ${found.branch}`
        : `plan ${planInfo.id}, worktree ${name} (already gone)`,
  };
}

async function mergeEvidence({ primary, forge, target, base, tip }) {
  if (!forge) return { refusal: "the remote is not on a Git host RoboRepo can read pull requests from, so the merge cannot be proven" };
  let prs;
  try {
    prs = await forge.pullRequests.findMergedPullRequests(primary, forge.repo, target.branch);
  } catch (error) {
    return { refusal: `the Git host could not be asked for the merged pull request: ${error.message}` };
  }
  const pr = Array.isArray(prs) ? prs.find((item) => item.headRefName === target.branch && !item.isCrossRepository) : null;
  if (!pr) return { refusal: `no merged pull request from ${target.branch} was found` };
  const problems = [];
  if (pr.state !== "MERGED") problems.push(`state is ${pr.state}, expected MERGED`);
  if (pr.baseRefName !== base) problems.push(`it merged into ${pr.baseRefName}, not ${base}`);
  if (!pr.mergeCommit?.oid) problems.push("the host reports no merge commit");
  // A local tip behind the pull request's head (the host updated the branch, and the worktree never
  // pulled) holds nothing the merge lacks; only commits after the head are refused.
  const behindHead = tip && tip !== pr.headRefOid && (await git(primary, ["merge-base", "--is-ancestor", tip, pr.headRefOid])).code === 0;
  if (tip && tip !== pr.headRefOid && !behindHead) {
    const headKnown = (await git(primary, ["cat-file", "-e", `${pr.headRefOid}^{commit}`])).ok;
    const late = headKnown ? await git(primary, ["log", "--oneline", "--no-decorate", `${pr.headRefOid}..${tip}`]) : { ok: false };
    const lines = late.ok ? late.stdout.trim().split("\n").filter(Boolean) : [];
    problems.push(!headKnown
      ? `the pull request's head ${short(pr.headRefOid)} is not in this repo (the host deleted the branch before it was fetched), so whether the local branch at ${short(tip)} holds more cannot be checked; compare them on the host`
      : lines.length
        ? `the local branch has commits made after the pull request's head ${short(pr.headRefOid)}, which never reached ${base}: ${lines.join("; ")}`
        : `the local branch is at ${short(tip)}, not the pull request's head ${short(pr.headRefOid)}`);
  }
  if (problems.length) return { refusal: `pull request #${pr.number}: ${problems.join("; ")}`, details: { number: pr.number, url: pr.url, head: pr.headRefOid, tip } };
  return { pr };
}

async function proveLanding({ primary, target, baseRef, tip, mergedPullRequest }) {
  if (!target.branch || !tip) {
    if (target.record && !target.worktreeName) return { status: "skipped", summary: "implemented on the base branch", evidence: { absorbingCommit: null } };
    // With no local branch to check, the merged commit itself must still be in the base before the
    // remote branch may be deleted: the base could have been reset since the merge.
    const merged = mergedPullRequest?.mergeCommit?.oid || target.recordedAbsorbingCommit || null;
    if (merged && (await git(primary, ["merge-base", "--is-ancestor", merged, baseRef])).code !== 0) {
      return { status: "refused", summary: `the local branch is gone, and the merged commit ${short(merged)} is not in ${baseRef}`, evidence: { base: baseRef, absorbingCommit: merged } };
    }
    return { status: "skipped", summary: "the local branch is already gone", evidence: { absorbingCommit: merged } };
  }
  let landing;
  if (target.record) {
    landing = await planLanding({ primary, record: target.record, base: baseRef, branch: target.branch, markdown: target.markdown });
  } else {
    landing = await inspectBranchLanding(primary, target.branch, { base: baseRef });
    // A fast-forward merge puts the branch's commits on the base's own line, which the branch check
    // cannot tell from a branch with no work. The merged pull request at this tip rules that out.
    if (landing.reason === "no own work" && mergedPullRequest?.headRefOid === tip) landing = await inspectCommitLanding(primary, tip, { base: baseRef });
  }
  const evidence = { base: baseRef, tip, absorbingCommit: landing.absorbingCommit ?? null, reused: Boolean(landing.reused) };
  if (!landing.landed) return { status: "refused", summary: `${target.branch} has not landed in ${baseRef}: ${landing.reason}`, evidence: { ...evidence, reason: landing.reason } };
  return { status: "ok", summary: `${target.branch} landed in ${baseRef.replace(/^refs\/(heads|remotes)\//, "")} at ${short(landing.absorbingCommit)}${landing.reused ? " (recorded commit verified)" : ""}`, evidence };
}

async function readCi({ forge, commit, cwd }) {
  if (!commit) return { status: "skipped", summary: "no merge or absorbing commit to read CI for", evidence: {} };
  if (!forge) return { status: "skipped", summary: "the remote is not on a Git host RoboRepo can read CI from", evidence: { commit } };
  let runs;
  try {
    runs = await forge.pullRequests.commitCheckRuns(cwd, forge.repo, commit);
  } catch (error) {
    return { status: "refused", summary: `CI for ${short(commit)} could not be read from the Git host: ${error.message}`, evidence: { commit } };
  }
  const failed = runs.filter((run) => run.status === "completed" && FAILED_CONCLUSIONS.has(run.conclusion));
  const running = runs.filter((run) => run.status !== "completed");
  const evidence = { commit, runs: runs.map(({ id, name, status, conclusion, url }) => ({ id, name, status, conclusion, url })) };
  if (failed.length) return { status: "refused", summary: `CI failed for ${short(commit)}: ${failed.map((run) => `${run.name ?? run.id} (${run.conclusion}) ${run.url}`).join(", ")}`, evidence };
  if (!runs.length) return { status: "ok", summary: `no CI runs for ${short(commit)}`, evidence };
  return { status: "ok", summary: running.length ? `${running.length} CI run${running.length === 1 ? "" : "s"} still in progress for ${short(commit)}, none failed` : `CI passed for ${short(commit)}`, evidence };
}

function serverResults(result) {
  return (result.servers || []).map(({ pid, ports, result: outcome }) => ({ pid, ports, result: outcome }));
}

async function stopServers({ d, target, plan, primary, dryRun }) {
  if (!target.worktree || !fs.existsSync(target.worktree.path)) return { status: "skipped", summary: "no worktree, so no servers to stop", evidence: {} };
  const result = plan
    ? await d.stopPlan({ cwd: primary, selector: target.record.plan.id, dryRun })
    : await d.stop(target.worktree.path, { dryRun });
  const servers = serverResults(result);
  if (!result.ok) {
    const left = servers.filter((server) => ["still-running", "failed"].includes(server.result));
    return { status: "refused", summary: `${left.length === 1 ? "a server" : `${left.length} servers`} did not stop (pid ${left.map((server) => server.pid).join(", ")}); stop ${left.length === 1 ? "it" : "them"}, then rerun`, evidence: { servers } };
  }
  if (result.supported === false) return { status: "skipped", summary: `server discovery is not supported here: ${(result.warnings || []).join("; ")}`, evidence: { servers } };
  if (!servers.length) return { status: "skipped", summary: "no dev servers were running from the worktree", evidence: { servers } };
  const verb = dryRun ? "would stop" : "stopped";
  return { status: "ok", summary: `${verb} ${servers.map((server) => `pid ${server.pid}${server.ports?.length ? ` (port ${server.ports.join(", ")})` : ""}`).join(", ")}`, evidence: { servers } };
}

async function deleteRemoteBranch({ forge, primary, remote, target, base, baseRef, protectedBranches, tip, mergedHead, mergeCommit, dryRun }) {
  if (!target.branch) {
    // A plan whose worktree is gone no longer names its branch. Its worktree name usually is the
    // branch name, so a remote branch by that name means the deletion cannot be confirmed.
    const guess = target.worktreeName;
    if (guess && forge && !protectedBranches.has(guess)) {
      const listed = await runGitProcess(primary, ["-c", "protocol.ext.allow=never", "ls-remote", "--heads", "--", remote, `refs/heads/${guess}`], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
      if (!listed.ok || listed.stdout.trim()) {
        return { status: "refused", summary: listed.ok
          ? `the plan's branch is unknown because its worktree is gone, and ${remote} still has a branch named ${guess}; check that it is the plan's branch, then delete it on the host`
          : `the plan's branch is unknown because its worktree is gone, and ${remote} could not be read to confirm no branch named ${guess} is left`, evidence: { branch: guess } };
      }
    }
    return { status: "skipped", summary: "the branch name is unknown because its worktree is gone", evidence: {} };
  }
  if (protectedBranches.has(target.branch)) return { status: "skipped", summary: `${target.branch} is the default or base branch; it is never deleted`, evidence: {} };
  if (!forge) return { status: "skipped", summary: "the remote is not on a Git host RoboRepo can delete branches on", evidence: {} };
  // The tracking ref is as of this run's fetch, which does not prune: after the host deleted the
  // branch it can still name the old tip. A remote branch holding commits that did not land is kept:
  // someone pushed work after the merge. Landed work is the local tip, the merged pull request's
  // head, or anything in the base.
  const trackingRef = `refs/remotes/${remote}/${target.branch}`;
  const remoteTip = await revParse(primary, trackingRef);
  if (remoteTip && remoteTip !== tip) {
    const covered = async (ref) => ref && (await git(primary, ["merge-base", "--is-ancestor", remoteTip, ref])).code === 0;
    // The merged pull request's head counts as landed only while its merge is still in the base:
    // landing was proven for the local tip, and the base may have been reset since the merge.
    const mergeInBase = Boolean(mergeCommit) && (await git(primary, ["merge-base", "--is-ancestor", mergeCommit, baseRef])).code === 0;
    if (!await covered(tip) && !(mergeInBase && await covered(mergedHead)) && !await covered(baseRef)) {
      return { status: "refused", summary: `${remote}/${target.branch} is at ${short(remoteTip)}, which is not in ${base}; it was kept`, evidence: { remoteTip } };
    }
  }
  if (dryRun) return { status: "ok", summary: `would delete ${target.branch} on the remote if it still exists`, evidence: {} };
  // The host deletes the branch only while it is still at the commit checked above: post-merge
  // commands and the server stop run between that check and this call, and a push in that window
  // must survive. A host that refuses (a protected branch, missing permission, an outage) fails this
  // row and the report keeps every row before it. By branch, cleanup still runs, since landing is
  // proven; by plan, the worktree and local branch are kept (see the caller).
  const expectedOid = remoteTip ?? mergedHead ?? tip;
  // The fetch reads every remote branch, so no tracking ref means the branch was not there then. One
  // created since is someone else's and is never deleted without a commit to hold the host to.
  if (!expectedOid) return { status: "skipped", summary: `${target.branch} was not on ${remote} when this run fetched; a branch created since is left alone`, evidence: {} };
  let outcome;
  try {
    outcome = await forge.pullRequests.deleteBranch(primary, forge.repo, target.branch, { expectedOid });
  } catch (error) {
    return { status: "failed", summary: `the Git host refused to delete ${target.branch}: ${error.message}; delete it on the host, or leave it`, evidence: { error: error.message } };
  }
  if (outcome === "moved") {
    return { status: "refused", summary: `${remote}/${target.branch} moved past ${short(expectedOid)} after it was checked, so it was kept; someone pushed to it during the wrap-up`, evidence: { outcome, expectedOid } };
  }
  if (remoteTip) await git(primary, ["update-ref", "-d", trackingRef, remoteTip]);
  if (outcome === "already-gone") return { status: "skipped", summary: `${target.branch} was already deleted on the remote`, evidence: { outcome } };
  return { status: "ok", summary: `deleted ${target.branch} on the remote`, evidence: { outcome } };
}

function cleanupOptions({ d, primary, cwd, target, base, baseRef, plan, tip, mergedPullRequest, dryRun }) {
  const exactName = Boolean(target.worktree?.name ?? target.worktreeName);
  return {
    cwd: primary,
    currentPath: cwd,
    stateRoot: d.stateRoot,
    apply: !dryRun,
    remove: target.worktree?.name ?? target.worktreeName ?? target.branch,
    // A worktree name selects only that worktree, never another one whose branch has that name.
    exactName,
    // With no worktree found, the branch name selects only that branch, never a worktree whose
    // administrative name happens to match it.
    branchOnly: !exactName && !plan,
    landedTip: tip && mergedPullRequest?.headRefOid === tip ? tip : null,
    // No pending branch retirement is retried unless the caller binds the one record it checked: a
    // worktree that disappears before cleanup takes its lock would otherwise retry an unchecked one.
    retryRecord: NO_RETRY,
    confirm: true,
    baseRef,
    ...(plan ? { plan: target.record.plan.id, base } : {}),
    ...(d.discover ? { discover: d.discover } : {}),
    ...(d.callerPids ? { callerPids: d.callerPids } : {}),
  };
}

const describeRow = (row) => [row.action, row.reason].filter(Boolean).join(": ");

async function cleanUp({ d, primary, cwd, target, base, baseRef, plan, tip, landing, mergedPullRequest, dryRun }) {
  if (plan && !target.worktreeName) return { status: "skipped", summary: "the plan has no worktree to remove", evidence: {} };
  const options = cleanupOptions({ d, primary, cwd, target, base, baseRef, plan, tip, mergedPullRequest, dryRun });
  // Read again: the `post-merge` cleanup hook that update-main's fast-forward can start may have
  // removed the worktree, its branch, or both since the run began.
  const worktree = target.worktree ? worktreeFor(primary, { name: target.worktree.name }) : null;
  const currentTip = target.branch ? await revParse(primary, `refs/heads/${target.branch}`) : null;
  if (!worktree) {
    if (!target.branch || !currentTip) {
      // A removal that left its branch behind is retried; otherwise there is nothing left.
      if (!options.remove) return { status: "skipped", summary: "the worktree and branch are already gone", evidence: {} };
      // The retry deletes the branch an earlier removal recorded after checking only its tip, and
      // the base can have moved since. It runs only for exactly one record, the one checked here
      // and bound to the retry: a record that appears or changes before cleanup's lock is kept.
      const pending = pendingBranchRetirements(primary, options.remove, { stateRoot: d.stateRoot });
      if (pending.length > 1) {
        // Several records for one name are ambiguous, so none is retried; only a branch still here
        // holds the session open, and only a person can say which one is safe to delete.
        const left = [];
        for (const branch of new Set(pending.map((record) => record.target?.branch).filter(Boolean))) {
          if (await revParse(primary, `refs/heads/${branch}`)) left.push(branch);
        }
        if (left.length) {
          return { status: "refused", summary: `kept local branch${left.length === 1 ? "" : "es"} ${left.join(", ")}: more than one earlier removal is pending for ${options.remove}, so none was retired; check that each branch's work is in ${base}, then delete it with git branch -D`, evidence: { branches: left } };
        }
      }
      if (pending.length !== 1) return { status: "skipped", summary: "the worktree and branch are already gone", evidence: {} };
      const record = pending[0];
      const pendingBranch = record.target?.branch ?? null;
      const pendingLeft = Boolean(pendingBranch && await revParse(primary, `refs/heads/${pendingBranch}`));
      if (pendingLeft) {
        const again = await proveLanding({ primary, target: { ...target, branch: pendingBranch }, baseRef, tip: record.target.tip, mergedPullRequest });
        if (again.status !== "ok") {
          return { status: "refused", summary: `kept local branch ${pendingBranch}, which an earlier removal left behind: its landing in ${baseRef} could not be proven again: ${again.summary}`, evidence: { landing: again.evidence } };
        }
      }
      const [retry] = await cleanupWorktrees({ ...options, retryRecord: { id: record.id, branch: pendingBranch, tip: record.target?.tip ?? null, absent: !pendingLeft } });
      if (retry?.action === "removed") {
        return { status: "ok", summary: pendingLeft ? `retired local branch ${pendingBranch}, which an earlier removal left behind` : "cleared an earlier removal's pending record; its branch was already gone", evidence: { rows: [retry] } };
      }
      if (pendingLeft && dryRun && retry?.eligible) return { status: "ok", summary: `would retire local branch ${pendingBranch}, which an earlier removal left behind`, evidence: { rows: [retry] } };
      // A branch an earlier removal left behind is still here: the session is not done.
      if (pendingBranch && await revParse(primary, `refs/heads/${pendingBranch}`)) {
        return { status: "refused", summary: `kept local branch ${pendingBranch}, which an earlier removal left behind: ${retry?.reason ?? "the retry did not run"}`, evidence: { rows: [retry] } };
      }
      return { status: "skipped", summary: "the worktree and branch are already gone", evidence: { rows: [retry] } };
    }
    if (landing.status !== "ok" || currentTip !== tip) {
      return { status: "refused", summary: `kept local branch ${target.branch}: it moved or its landing was not proven in this run`, evidence: {} };
    }
    if (dryRun) return { status: "ok", summary: `would delete local branch ${target.branch}`, evidence: {} };
    // The base can move while post-merge commands run; prove landing again against it now, before a
    // pending retirement retry, which checks only the branch tip, can delete the branch.
    const again = await proveLanding({ primary, target, baseRef, tip, mergedPullRequest });
    if (again.status !== "ok") {
      return { status: "refused", summary: `kept local branch ${target.branch}: its landing in ${baseRef} could not be proven again: ${again.summary}`, evidence: { landing: again.evidence } };
    }
    // The retry acts on whichever branch and tip the pending record names, and a reused worktree
    // name can name another branch; only this branch at this tip was just proven, so the retry runs
    // only for that record.
    const pending = pendingBranchRetirements(primary, options.remove, { stateRoot: d.stateRoot });
    if (pending.length === 1 && pending[0].target?.branch === target.branch && pending[0].target?.tip === tip) {
      const [retry] = await cleanupWorktrees({ ...options, retryRecord: { id: pending[0].id, branch: target.branch, tip } });
      if (retry?.action === "removed") return { status: "ok", summary: `deleted local branch ${target.branch}`, evidence: { rows: [retry] } };
    }
    const removed = await removeLandedBranch(primary, target.branch, { stateRoot: d.stateRoot, tip });
    return removed.ok
      ? { status: "ok", summary: `deleted local branch ${target.branch}`, evidence: {} }
      : { status: "refused", summary: `kept local branch ${target.branch}: ${removed.reason}`, evidence: {} };
  }

  let [row] = await cleanupWorktrees(options);
  const evidence = { rows: [row] };
  if (row?.action === "removed") return { status: "ok", summary: `removed worktree ${row.path} and branch ${row.branch}`, evidence };
  if (dryRun && row?.eligible) return { status: "ok", summary: `would remove worktree ${row.path} and branch ${row.branch}`, evidence };

  // Leftovers: a landed worktree whose only remaining paths Git never tracked.
  if (row?.state !== "landed" || row.preservation !== "remaining" || !row.remainingPaths?.length) {
    return { status: "refused", summary: `kept worktree ${worktree.path}: ${describeRow(row ?? {}) || "cleanup reported nothing"}`, evidence };
  }
  const tracked = await trackedPaths(worktree.path, row.remainingPaths);
  if (tracked.error) return { status: "refused", summary: `kept worktree ${worktree.path}: could not tell which leftovers Git tracks (${tracked.error})`, evidence };
  if (tracked.paths.length) {
    return { status: "refused", summary: `kept worktree ${worktree.path}: tracked changes never reached ${base}: ${tracked.paths.join(", ")}`, evidence: { ...evidence, trackedPaths: tracked.paths } };
  }
  const name = `wrapup-${worktree.name}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 100);
  if (dryRun) {
    return { status: "ok", summary: `would move ${row.remainingPaths.length} untracked leftover${row.remainingPaths.length === 1 ? "" : "s"} to a new subfolder of scratch folder ${name}, then remove worktree ${row.path}`, evidence: { ...evidence, leftovers: row.remainingPaths } };
  }
  // Each run gets its own subfolder, named for the repo and the time, so two worktrees with one name
  // (in two repos, or across runs) never overwrite each other's leftovers.
  const run = `${path.basename(primary)}-${new Date().toISOString().replace(/[:.]/g, "-")}`.replace(/[^A-Za-z0-9._-]/g, "-");
  const folder = path.join(openScratchFolder(scratchRoot(d.stateRoot), name), run);
  fs.mkdirSync(folder);
  const moved = moveLeftovers(worktree.path, row.remainingPaths, folder);
  evidence.leftovers = { folder, moved };
  [row] = await cleanupWorktrees(options);
  evidence.rows.push(row);
  if (row?.action === "removed") {
    return { status: "ok", summary: `moved ${moved.length} untracked leftover${moved.length === 1 ? "" : "s"} to ${folder} (deleted 14 days after its last change), then removed worktree ${row.path} and branch ${row.branch}`, evidence };
  }
  return { status: "refused", summary: `moved ${moved.length} leftover${moved.length === 1 ? "" : "s"} to ${folder}, but cleanup still kept worktree ${worktree.path}: ${describeRow(row ?? {})}`, evidence };
}

// The paths among `paths` that Git tracks in the index or in HEAD.
async function trackedPaths(worktree, paths) {
  const found = new Set();
  for (const args of [["ls-files", "-z", "--cached", "--"], ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--"]]) {
    const result = await git(worktree, ["--literal-pathspecs", ...args, ...paths]);
    if (!result.ok) return { error: result.stderr.trim() || `git ${args[0]} failed`, paths: [] };
    for (const item of result.stdout.split("\0").filter(Boolean)) found.add(item);
  }
  return { paths: [...found].sort() };
}

// Moves each path, keeping its path relative to the worktree. A symlink moves as itself.
function moveLeftovers(worktree, paths, folder) {
  const moved = [];
  for (const relative of paths) {
    const parts = relative.split("/");
    if (path.isAbsolute(relative) || parts.includes("..") || parts.includes("")) throw new Error(`refusing to move a leftover outside the worktree: ${relative}`);
    const source = path.join(worktree, ...parts);
    const destination = path.join(folder, ...parts);
    try { fs.lstatSync(source); } catch { continue; }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
      fs.renameSync(source, destination);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      fs.rmSync(source, { recursive: true, force: true });
    }
    moved.push(relative);
  }
  return moved;
}

const MARKS = { ok: "✓", skipped: "–", refused: "✗", failed: "✗", "not-run": "·" };
const LABELS = {
  target: "Target", "update-main": "Update main", "merge-evidence": "Merge evidence", landing: "Landing", ci: "CI",
  "post-merge": "Post-merge commands", servers: "Dev servers", "remote-branch": "Remote branch", cleanup: "Worktree and branch",
};

export function formatWrapUp(report) {
  const lines = report.steps.map((row) => `${MARKS[row.status]} ${LABELS[row.step]}: ${row.summary}`);
  if (report.primary) lines.push(`Primary checkout: ${report.primary}`);
  if (report.dryRun) lines.push("Dry run: nothing was changed.");
  else if (report.safeToArchive) lines.push("→ Safe to archive this session");
  else lines.push("→ Not safe to archive yet: settle the ✗ lines above, then rerun");
  return lines.join("\n");
}
