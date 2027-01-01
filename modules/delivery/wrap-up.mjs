// `roborepo delivery wrap-up`: cleans up after a merged pull request, for quick changes (branch mode)
// and closed plans (plan mode), in one place. Branch mode also takes a branch whose work is already in
// the base with no merged pull request of its own. It orders steps other modules own:
//
//   target -> update main -> merge evidence -> landing -> CI
//          -> stop servers -> remote branch -> guarded cleanup (moving untracked leftovers once)
//          -> sweep of the repo's other worktrees
//
// It never runs the repo's post-merge commands: `roborepo delivery post-merge` does, as its own
// command, because the push guard asks before that one while the merge changed agent permissions.
//
// A refusal in target, merge evidence, landing, or CI keeps the worktree, local branch, and remote
// branch. A refused update-main is reported and the run continues. After the servers
// step, another agent session in the worktree (never stopped, nor are the servers beside it) or a
// server still running keeps everything after it, and a cleanup guard keeps the worktree
// and local branch (the remote branch is gone by then, which is safe because landing is proven).
// Work already done reports `skipped`, so a rerun is safe.
//
// `--closed` cleans up a branch whose pull request was closed without merging. Its proof and removal are
// closed-change.mjs's, landing and CI are skipped because nothing merged, and the remote branch goes
// last: until the worktree is removed, a file nobody has seen can still stop the run, and then both
// branches stay.
//
// The sweep runs only after cleanup removed the target or found it gone: it would otherwise judge a
// worktree this run just decided to keep. Its row never fails the run or its safe-to-archive answer.
import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { pendingBranchRetirements, removeLandedBranch } from "../repositories/worktree-removal.mjs";
import { stopPlanServers } from "../plan-suite/stop-servers.mjs";
import { describeSessions, freeSessions } from "../developer-runtime/agent-sessions.mjs";
import { stopCheckoutServers } from "../developer-runtime/stop.mjs";
import { cleanupWorktrees } from "../../scripts/cli/worktree-cleanup.mjs";
import { STATE_ROOT } from "../../scripts/cli/paths.mjs";
import { shellQuote } from "../../scripts/harnesses/shell-quote.mjs";
import { proveClosed, removeClosed } from "./closed-change.mjs";
import { leftoverScratchName, moveLeftovers, openLeftoverFolder } from "./leftovers.mjs";
import { defaultForge, git, proveLanding, proveMerge, Report, reportLines, resolveTarget, revParse, short, worktreeFor } from "./merged-change.mjs";
import { fetchTrackingRefs } from "./operations.mjs";
import { isProtectedBranch } from "./protected-branches.mjs";
import { sweepOtherWorktrees } from "./other-worktrees.mjs";
import { primaryCheckout, updateMain } from "./update-main.mjs";

// A retry binding no record matches.
const NO_RETRY = Object.freeze({ id: null, branch: null, tip: null });

export const WRAP_UP_STEPS = Object.freeze(["target", "update-main", "merge-evidence", "landing", "ci", "servers", "remote-branch", "cleanup", "other-worktrees"]);

const DEFAULTS = Object.freeze({
  forge: defaultForge,
  stop: stopCheckoutServers,
  stopPlan: stopPlanServers,
  sweep: sweepOtherWorktrees,
  discover: undefined,
  callerPids: null,
  stateRoot: STATE_ROOT,
});

// Options: `branch` or `plan` (neither: the current worktree's branch), `closed` (the branch's pull
// request was closed without merging), `remote`, `base` (default: the remote's default branch), `dryRun`, and
// `deps` to replace the forge, server, and state hooks in tests.
export async function wrapUp({ cwd = process.cwd(), branch = null, plan = null, remote = "origin", base: requestedBase = null, closed = false, dryRun = false, deps = {} } = {}) {
  if (branch && plan) throw new Error("Pass --branch or --plan, not both");
  if (closed && !branch) throw new Error("--closed needs --branch <name>");
  const d = { ...DEFAULTS, ...deps };
  const report = new Report({ stepNames: WRAP_UP_STEPS, mode: plan ? "plan" : "branch", dryRun });
  const primary = await primaryCheckout(cwd);
  report.primary = primary;
  const forge = await d.forge({ primary, remote });

  const { target, base, defaultBranch, protectedBranches } = await resolveTarget({
    cwd, primary, branch, plan, remote, requestedBase,
    planStates: { accepted: ["completed"], otherwise: "/plan-close closes it before wrapping up" },
  });
  report.target = target.public;
  // `post-merge` takes such a branch, because it deletes nothing.
  if (!target.refusal && target.branch && await isProtectedBranch(primary, target.branch, remote)) {
    target.refusal = `${target.branch} is a protected branch, which this command never deletes`;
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

  if (closed) return wrapUpClosed({ d, report, primary, cwd, forge, remote, target, base, baseRef, defaultBranch, protectedBranches, tip, dryRun });

  const { proven, mergedPullRequest, landing } = await proveMerge({ report, primary, forge, target, base, baseRef, tip, remote });
  if (!proven) return report.finish();

  // Dev servers running from the worktree. One that keeps running keeps everything after it, and so
  // does another agent session working there.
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
  if (["ok", "skipped"].includes(cleaned.status)) await sweepOthers({ d, report, primary, cwd, target, remote, defaultBranch, dryRun });
  // No pull request records these commits, and the base can hold their changes without them.
  const unrecorded = !plan && !mergedPullRequest && cleaned.status === "ok" && !dryRun;
  return { ...report.finish(), ...(unrecorded && { restoreCommand: `git branch ${shellQuote(target.branch)} ${tip}` }) };
}

async function sweepOthers({ d, report, primary, cwd, target, remote, defaultBranch, dryRun }) {
  const others = await d.sweep({
    cwd: primary, currentPath: cwd, stateRoot: d.stateRoot, apply: !dryRun, exclude: target.worktree?.path ?? null,
    baseRef: `refs/remotes/${remote}/${defaultBranch}`, ...serverDeps(d),
  });
  report.add("other-worktrees", others.status, others.summary, { rows: others.rows });
}

async function wrapUpClosed({ d, report, primary, cwd, forge, remote, target, base, baseRef, defaultBranch, protectedBranches, tip, dryRun }) {
  const { status, summary, evidence, proof } = await proveClosed({ primary, forge, remote, target, cwd, tip });
  report.add("merge-evidence", status, summary, evidence);
  if (status !== "ok") return report.finish();
  report.add("landing", "skipped", "nothing merged");
  report.add("ci", "skipped", "nothing merged");

  const stop = lookThenStop(d.stop);
  const servers = await stopServers({ d: { ...d, stop }, target, plan: null, primary, dryRun });
  // Elsewhere an unsupported lookup is reported and the run goes on, because the work landed.
  if (servers.unsupported) {
    const running = servers.evidence.servers.filter((server) => server.result === "would-stop").map((server) => server.pid);
    const left = running.length ? `; dev servers there were left running (pid ${running.join(", ")})` : "";
    report.add("servers", "refused", `kept worktree ${target.worktree.path}: whether an agent session is working there could not be looked up: ${servers.reason}${left}`, servers.evidence);
    return report.finish();
  }
  report.add("servers", servers.status, servers.summary, servers.evidence);
  if (servers.status === "refused") return report.finish();

  const cleaned = await removeClosed({ primary, cwd, target, baseRef, tip, stateRoot: d.stateRoot, stop, dryRun });
  report.add("cleanup", cleaned.status, cleaned.summary, cleaned.evidence);
  if (cleaned.status === "refused") return report.finish();

  const deleted = await deleteRemoteBranch({ forge, primary, remote, target, base, baseRef, protectedBranches, tip, provenCommit: proof.head, dryRun });
  report.add("remote-branch", deleted.status, deleted.summary, deleted.evidence);
  await sweepOthers({ d, report, primary, cwd, target, remote, defaultBranch, dryRun });
  return {
    ...report.finish(),
    restoreCommand: dryRun ? null : `git fetch ${shellQuote(remote)} ${shellQuote(`${proof.reference}:refs/heads/${target.branch}`)}`,
  };
}

// Stops nothing unless a look first shows that no agent session is there: a refused cleanup keeps the
// checkout, and a session the look could not rule out may be using its servers.
function lookThenStop(stop) {
  return async (checkout, options) => {
    const found = await stop(checkout, { ...options, dryRun: true });
    const clear = found.ok && found.supported !== false && !found.unread && !found.sessions?.length;
    return options.dryRun || !clear ? found : stop(checkout, options);
  };
}

function serverResults(result) {
  return (result.servers || []).map(({ pid, ports, result: outcome, error }) => ({ pid, ports, result: outcome, ...(error ? { error } : {}) }));
}

async function stopServers({ d, target, plan, primary, dryRun }) {
  if (!target.worktree || !fs.existsSync(target.worktree.path)) return { status: "skipped", summary: "no worktree, so no servers to stop", evidence: {} };
  const result = plan
    ? await d.stopPlan({ cwd: primary, selector: target.record.plan.id, dryRun, forRemoval: true })
    : await d.stop(target.worktree.path, { dryRun, forRemoval: true });
  const servers = serverResults(result);
  const sessions = (result.sessions || []).map(({ pid, ports, agent }) => ({ pid, ports, agent }));
  if (sessions.length) {
    const left = servers.length ? `; dev servers there were left running (pid ${servers.map((server) => server.pid).join(", ")})` : "";
    return { status: "refused", summary: `kept worktree ${target.worktree.path}: ${describeSessions(sessions)}; ${freeSessions(sessions)}, then rerun${left}`, evidence: { servers, sessions } };
  }
  if (!result.ok) {
    const left = servers.filter((server) => ["still-running", "failed"].includes(server.result));
    return { status: "refused", summary: `${left.length === 1 ? "a server" : `${left.length} servers`} did not stop (pid ${left.map((server) => `${server.pid}${server.error ? `: ${server.error}` : ""}`).join(", ")}); stop ${left.length === 1 ? "it" : "them"}, then rerun`, evidence: { servers } };
  }
  const reason = (result.warnings || []).join("; ");
  const unknown = result.supported === false || result.unread ? { unsupported: true, reason } : {};
  if (unknown.unsupported && !servers.length) return { status: "skipped", ...unknown, summary: `dev servers could not be looked up here: ${reason}`, evidence: { servers } };
  if (!servers.length) return { status: "skipped", summary: "no dev servers were running from the worktree", evidence: { servers } };
  const verb = dryRun ? "would stop" : "stopped";
  return { status: "ok", summary: `${verb} ${servers.map((server) => `pid ${server.pid}${server.ports?.length ? ` (port ${server.ports.join(", ")})` : ""}`).join(", ")}${unknown.unsupported ? `; others could not be looked up: ${reason}` : ""}`, ...unknown, evidence: { servers } };
}

// `provenCommit` is a commit the caller proved recoverable whatever the base holds: anything in it may go.
async function deleteRemoteBranch({ forge, primary, remote, target, base, baseRef, protectedBranches, tip, mergedHead = null, mergeCommit = null, provenCommit = null, dryRun }) {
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
    if (!await covered(tip) && !await covered(provenCommit) && !(mergeInBase && await covered(mergedHead)) && !await covered(baseRef)) {
      return { status: "refused", summary: `${remote}/${target.branch} is at ${short(remoteTip)}, which is not in ${base}; it was kept`, evidence: { remoteTip } };
    }
  }
  if (dryRun) return { status: "ok", summary: `would delete ${target.branch} on the remote if it still exists`, evidence: {} };
  // The host deletes the branch only while it is still at the commit checked above: a push between
  // that check and this call must survive. A host that refuses (a protected branch, missing permission, an outage) fails this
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
    ...serverDeps(d),
  };
}

function serverDeps(d) {
  return { ...(d.discover ? { discover: d.discover } : {}), ...(d.callerPids ? { callerPids: d.callerPids } : {}) };
}

const leftBehind = (row) => row.leftoverPaths?.length ? `; still in its folder: ${row.leftoverPaths.join(", ")}` : "";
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
    // The base can move while the run goes on; prove landing again against it now, before a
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
  if (row?.action === "removed") return { status: "ok", summary: `removed worktree ${row.path} and branch ${row.branch}${leftBehind(row)}`, evidence };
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
  if (dryRun) {
    return { status: "ok", summary: `would move ${row.remainingPaths.length} untracked leftover${row.remainingPaths.length === 1 ? "" : "s"} to a new subfolder of scratch folder ${leftoverScratchName(worktree)}, then remove worktree ${row.path}`, evidence: { ...evidence, leftovers: row.remainingPaths } };
  }
  const folder = openLeftoverFolder({ primary, worktree, stateRoot: d.stateRoot });
  const moved = moveLeftovers(worktree.path, row.remainingPaths, folder);
  evidence.leftovers = { folder, moved };
  [row] = await cleanupWorktrees(options);
  evidence.rows.push(row);
  if (row?.action === "removed") {
    return { status: "ok", summary: `moved ${moved.length} untracked leftover${moved.length === 1 ? "" : "s"} to ${folder} (deleted 14 days after its last change), then removed worktree ${row.path} and branch ${row.branch}${leftBehind(row)}`, evidence };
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

// `command` is this run's own command without `--dry-run`, for the line that names what to run next.
export function formatWrapUp(report, { command = "roborepo delivery wrap-up" } = {}) {
  const lines = reportLines(report);
  if (report.restoreCommand) lines.push(`To bring the branch back: ${report.restoreCommand}`);
  const closedCommand = report.steps.find((row) => row.evidence?.closedCommand)?.evidence.closedCommand;
  const next = closedCommand ? ` Next, if this work is abandoned, alone in its shell call: ${closedCommand}` : "";
  if (report.dryRun) lines.push(`Dry run: nothing was changed.${report.ok ? ` Next, alone in its shell call: ${command}` : next}`);
  else if (report.safeToArchive) lines.push("→ Cleanup is done. Safe to archive this session if its post-merge commands and checks are done too");
  else {
    lines.push(next
      ? `→ Not safe to archive yet.${next}`
      : `→ Not safe to archive yet: settle the ✗ lines above. Then, alone in its shell call: ${command}`);
  }
  return lines.join("\n");
}
