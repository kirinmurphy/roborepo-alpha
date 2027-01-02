// What `roborepo delivery post-merge` and `roborepo delivery wrap-up` share: which merged branch or
// plan a run is about, the proof that it merged and landed, CI for the merged commit, and the report
// both print. Neither command runs a repo's commands or removes anything until these steps pass.
import fs from "node:fs";
import path from "node:path";
import { forgeProviderById, providerForRemoteUrl } from "../forge/index.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { linkedWorktrees } from "../repositories/worktree-inventory.mjs";
import { inspectBranchLanding, inspectCommitLanding } from "../repositories/worktree-landed.mjs";
import { buildRepositoryPlanSnapshot, selectRepositoryPlan } from "../plan-suite/index.mjs";
import { planLanding, recordedAbsorbingCommit } from "../plan-suite/landing-gate.mjs";
import { linkedWorktreeNamed } from "../plan-suite/plan-git.mjs";
import { activeWorktreeNames } from "../../scripts/cli/worktree-policy.mjs";
import { shellQuote } from "../../scripts/harnesses/shell-quote.mjs";
import { ciChecks } from "./ci-status.mjs";
import { remoteDefaultBranch } from "./operations.mjs";

// Conclusions that mean a run found a problem. A cancelled or skipped run is reported, not refused:
// a newer push or a concurrency group cancels runs that found nothing.
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "action_required"]);
export const short = (sha) => (sha ? sha.slice(0, 12) : "(none)");

export async function git(cwd, args) {
  return runGitProcess(cwd, args);
}

// The forge calls for this repo's remote: `{ pullRequests, repo }`, or null when no provider with
// pull requests serves it.
export async function defaultForge({ primary, remote }) {
  const urls = await git(primary, ["remote", "get-url", "--all", remote]);
  if (!urls.ok) return null;
  const found = providerForRemoteUrl(urls.stdout.trim());
  if (!found?.provider.manifest.capabilities.includes("pull-requests")) return null;
  return { pullRequests: forgeProviderById(found.provider.id).adapters.pullRequests, repo: `${found.host}/${found.repo}` };
}

// `stepNames` is the command's steps in order.
export class Report {
  constructor({ stepNames, mode, dryRun = false }) {
    this.stepNames = stepNames;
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
    for (const step of this.stepNames) if (!done.has(step)) this.steps.push({ step, status: "not-run", summary: "not run: an earlier step stopped the run", evidence: {} });
    this.steps.sort((a, b) => this.stepNames.indexOf(a.step) - this.stepNames.indexOf(b.step));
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

// The branch or plan a run is about, and the base it merged into. `planStates` is the plan folders the
// command accepts, with what it says about a plan in another one. A `target.refusal` means the run
// must stop.
export async function resolveTarget({ cwd, primary, branch, plan, remote, requestedBase, planStates }) {
  // The remote's default branch is never a target or deleted, whatever --base names.
  const defaultBranch = await remoteDefaultBranch(primary, remote);
  const base = requestedBase ?? defaultBranch;
  const protectedBranches = new Set([defaultBranch, base]);
  const target = plan ? await planTarget(primary, cwd, plan, planStates) : await branchTarget(primary, cwd, branch);
  // In plan mode too: a plan whose worktree has the base branch out must not lose that branch.
  if (target.public?.branch && protectedBranches.has(target.public.branch)) {
    const which = target.public.branch === defaultBranch ? "the remote's default branch" : "the base branch";
    target.refusal = plan
      ? `the plan's worktree has ${target.public.branch} checked out, which is ${which}, not a merged feature branch`
      : `${target.public.branch} is ${which}; name the merged branch with --branch`;
  }
  return { target, base, defaultBranch, protectedBranches };
}

// Adds the merge-evidence, landing, and ci rows, stopping at the first refusal. `proven` is false
// then, and the caller finishes its report. With `remote`, a branch that has no merged pull request of
// its own is also accepted when its work is already in the base (`landedWithoutMerge`); a caller that
// runs commands once this passes leaves it out.
export async function proveMerge({ report, primary, forge, target, base, baseRef, tip, remote = null }) {
  // The merged pull request for this branch, into the base, at the commit this branch holds.
  let mergedPullRequest = null;
  if (target.record) {
    report.add("merge-evidence", "skipped", "plan mode: the landing check proves the merge");
  } else {
    const evidence = await mergeEvidence({ primary, forge, target, base, tip });
    if (evidence.noneMerged && remote) {
      const landed = await landedWithoutMerge({ primary, forge, target, baseRef, tip, remote, noneMerged: evidence.refusal });
      report.add("merge-evidence", landed.status, landed.summary, landed.evidence);
      if (landed.status !== "ok") return { proven: false };
      return proveLandedAndCi({ report, primary, forge, target, baseRef, tip, landing: landed.landing });
    }
    if (evidence.refusal) {
      report.add("merge-evidence", "refused", evidence.refusal, evidence.details);
      return { proven: false };
    }
    mergedPullRequest = evidence.pr;
    report.add("merge-evidence", "ok", `pull request #${evidence.pr.number} merged into ${base} at ${short(evidence.pr.mergeCommit?.oid)}`, { number: evidence.pr.number, url: evidence.pr.url, mergeCommit: evidence.pr.mergeCommit?.oid ?? null, head: evidence.pr.headRefOid });
  }
  return proveLandedAndCi({ report, primary, forge, target, baseRef, tip, mergedPullRequest });
}

async function proveLandedAndCi({ report, primary, forge, target, baseRef, tip, mergedPullRequest = null, landing = null }) {
  landing ??= await proveLanding({ primary, target, baseRef, tip, mergedPullRequest });
  report.add("landing", landing.status, landing.summary, landing.evidence);
  if (landing.status === "refused") return { proven: false };

  // CI on the base branch, for the merge commit or the absorbing commit.
  const ciCommit = mergedPullRequest?.mergeCommit?.oid || landing.evidence.absorbingCommit || target.recordedAbsorbingCommit || null;
  const ci = await readCi({ forge, commit: ciCommit, heads: [mergedPullRequest?.headRefOid, tip], cwd: primary });
  report.add("ci", ci.status, ci.summary, ci.evidence);
  return { proven: ci.status !== "refused", mergedPullRequest, landing };
}

// Whether a branch with no merged pull request is finished anyway: Git finds its work in the base, no
// pull request for it is open, and the remote branch holds nothing more. A closed pull request whose
// work is not in the base gets the command that cleans it up.
async function landedWithoutMerge({ primary, forge, target, baseRef, tip, remote, noneMerged }) {
  const { branch } = target;
  const refuse = (summary, evidence = {}) => ({ status: "refused", summary, evidence });
  let pullRequest;
  try {
    pullRequest = (await forge.pullRequests.branchStatuses(primary, forge.repo, [branch])).get(branch) ?? null;
  } catch (error) {
    return refuse(`${noneMerged}, and the Git host could not be asked whether one is open: ${error.message}`);
  }
  const evidence = pullRequest ? { number: pullRequest.number, url: pullRequest.url } : {};
  if (["open", "draft"].includes(pullRequest?.state)) return refuse(`pull request #${pullRequest.number} for ${branch} is still open`, evidence);
  const closedCommand = pullRequest?.state === "closed" ? closedWrapUpCommand(branch, remote) : null;
  const closed = closedCommand ? `; pull request #${pullRequest.number} was closed without merging` : "";
  const unproven = (reason) => refuse(`${noneMerged}${closed}, and ${reason}`, { ...evidence, ...(closedCommand && { closedCommand }) });
  if (!tip) return unproven("its local branch is gone, so its work cannot be looked for in the base");
  const landing = await proveLanding({ primary, target, baseRef, tip, mergedPullRequest: null });
  if (landing.status !== "ok") return unproven(landing.summary);
  const remoteTip = await revParse(primary, `refs/remotes/${remote}/${branch}`);
  if (remoteTip && (await git(primary, ["merge-base", "--is-ancestor", remoteTip, tip])).code !== 0) {
    return unproven(`${remote}/${branch} is at ${short(remoteTip)}, which the local branch does not hold`);
  }
  return { status: "ok", summary: `${noneMerged}, but its work is already in the base`, evidence, landing };
}

// The command that cleans up a branch whose pull request was closed without merging.
export function closedWrapUpCommand(branch, remote = "origin") {
  return `roborepo delivery wrap-up --branch ${shellQuote(branch)} --closed${remote === "origin" ? "" : ` --remote ${shellQuote(remote)}`}`;
}

export async function revParse(cwd, ref) {
  const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok ? result.stdout.trim() : null;
}

export function worktreeFor(primary, { name = null, branch = null }) {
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

async function planTarget(primary, cwd, selector, planStates) {
  let record;
  try {
    record = selectRepositoryPlan(buildRepositoryPlanSnapshot({ cwd: primary }), selector, { cwd });
  } catch (error) {
    return { public: { plan: selector }, refusal: error.message };
  }
  const planInfo = { id: record.plan.id, path: record.plan.relativePath, lifecycle: record.plan.lifecycle };
  if (!planStates.accepted.includes(record.plan.lifecycle)) {
    return { public: { plan: planInfo }, refusal: `plan ${planInfo.id} is in ${planInfo.lifecycle}/, not ${planStates.accepted.map((state) => `${state}/`).join(" or ")}; ${planStates.otherwise}` };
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
  if (!pr) return { noneMerged: true, refusal: `no merged pull request from ${target.branch} was found` };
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

export async function proveLanding({ primary, target, baseRef, tip, mergedPullRequest }) {
  if (!target.branch || !tip) {
    if (target.record && !target.worktreeName) return { status: "skipped", summary: "implemented on the base branch", evidence: { absorbingCommit: null } };
    // With no local branch to check, the merged commit itself must still be in the base before the
    // remote branch may be deleted: the base could have been reset since the merge.
    const merged = mergedPullRequest?.mergeCommit?.oid || target.recordedAbsorbingCommit || null;
    if (merged && (await git(primary, ["merge-base", "--is-ancestor", merged, baseRef])).code !== 0) {
      return { status: "refused", summary: `the local branch is gone, and the merged commit ${short(merged)} is not in ${baseRef}`, evidence: { base: baseRef, absorbingCommit: merged } };
    }
    // Closing proved a completed plan's landing. A plan still in review has no such proof, so with its
    // branch gone only a recorded absorbing commit, checked above, shows that it landed.
    if (!merged && target.record?.plan.lifecycle === "review") {
      return { status: "refused", summary: `worktree ${target.worktreeName} has no branch that can be read, and the plan records no absorbing commit, so its landing in ${baseRef} cannot be proven; recreate the worktree on the plan's branch, then rerun`, evidence: { base: baseRef, absorbingCommit: null } };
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

// The first of `heads`, the commits the pull request was tested at, that holds exactly the files
// `commit` does; null when the merge changed them.
async function sameFilesHead(cwd, commit, heads) {
  const tree = async (sha) => {
    const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${sha}^{tree}`]);
    return result.ok ? result.stdout.trim() : null;
  };
  const merged = await tree(commit);
  for (const head of heads.filter(Boolean)) if (merged && await tree(head) === merged) return head;
  return null;
}

// The failed run's failed checks, when none of them ever started (the host had no machine for them)
// and each passed at `head`, which holds the same files. Null when any of that is unproven, a host that
// cannot say included, so the run still counts as failed.
async function neverStartedChecks({ forge, run, head, cwd }) {
  let jobs, headChecks;
  try {
    [jobs, headChecks] = await Promise.all([
      forge.pullRequests.runJobs(cwd, forge.repo, run.id),
      forge.pullRequests.commitChecks(cwd, forge.repo, head),
    ]);
  } catch {
    return null;
  }
  const failed = jobs.filter((job) => job.outcome === "failed");
  const passedAtHead = (job) => {
    const same = ciChecks(headChecks).filter((check) => check.workflow === run.name && check.name === job.name);
    return same.length > 0 && same.every((check) => check.outcome === "succeeded");
  };
  return failed.length > 0 && failed.every((job) => !job.started && passedAtHead(job)) ? failed.map((job) => job.name) : null;
}

// `heads` are the commits the pull request was tested at.
async function readCi({ forge, commit, heads, cwd }) {
  if (!commit) return { status: "skipped", summary: "no merge or absorbing commit to read CI for", evidence: {} };
  if (!forge) return { status: "skipped", summary: "the remote is not on a Git host RoboRepo can read CI from", evidence: { commit } };
  let runs;
  try {
    runs = await forge.pullRequests.commitCheckRuns(cwd, forge.repo, commit);
  } catch (error) {
    return { status: "refused", summary: `CI for ${short(commit)} could not be read from the Git host: ${error.message}`, evidence: { commit } };
  }
  const failed = [];
  const neverStarted = [];
  const failedRuns = runs.filter((run) => run.status === "completed" && FAILED_CONCLUSIONS.has(run.conclusion));
  const head = failedRuns.length ? await sameFilesHead(cwd, commit, heads) : null;
  for (const run of failedRuns) {
    const checks = head && await neverStartedChecks({ forge, run, head, cwd });
    if (checks) neverStarted.push(...checks);
    else failed.push(run);
  }
  const running = runs.filter((run) => run.status !== "completed");
  const evidence = {
    commit, runs: runs.map(({ id, name, status, conclusion, url }) => ({ id, name, status, conclusion, url })),
    ...(neverStarted.length && { neverStarted: { checks: neverStarted, passedAt: head } }),
  };
  if (failed.length) return { status: "refused", summary: `CI failed for ${short(commit)}: ${failed.map((run) => `${run.name ?? run.id} (${run.conclusion}) ${run.url}`).join(", ")}`, evidence };
  if (!runs.length) return { status: "ok", summary: `no CI runs for ${short(commit)}`, evidence };
  const ended = (conclusion) => runs.filter((run) => run.status === "completed" && run.conclusion === conclusion).length;
  // A failed run accepted above counts as a pass: its checks passed on the same files.
  const nothingPassed = !neverStarted.length && ended("cancelled") + ended("skipped") === runs.length;
  const wasEnded = (count, how) => count ? `${count} run${count === 1 ? " was" : "s were"} ${how}` : null;
  const notRun = [wasEnded(ended("cancelled"), "cancelled"), nothingPassed ? wasEnded(ended("skipped"), "skipped") : null].filter(Boolean);
  const passed = running.length ? `${running.length} CI run${running.length === 1 ? "" : "s"} still in progress for ${short(commit)}, none failed`
    : `${nothingPassed ? "no CI failure" : "CI passed"} for ${short(commit)}`;
  const stoodIn = neverStarted.length ? `; ${neverStarted.join(", ")} never started there, and passed on the same files at ${short(head)}` : "";
  return { status: "ok", summary: `${[passed, notRun.join(", ")].filter(Boolean).join("; ")}${stoodIn}`, evidence };
}

const MARKS = { ok: "✓", skipped: "–", refused: "✗", failed: "✗", "not-run": "·" };
const LABELS = {
  target: "Target", "update-main": "Update main", base: "Local base", "merge-evidence": "Merge evidence", landing: "Landing", ci: "CI",
  "post-merge": "Post-merge commands", servers: "Dev servers", "remote-branch": "Remote branch", cleanup: "Worktree and branch",
  "other-worktrees": "Other worktrees",
};

// One line per step, then the primary checkout, which a rerun is started from.
export function reportLines(report) {
  const lines = report.steps.map((row) => `${MARKS[row.status]} ${LABELS[row.step]}: ${row.summary}`);
  if (report.primary) lines.push(`Primary checkout: ${report.primary}`);
  return lines;
}
