import fs from "node:fs";
import path from "node:path";
import { assessWorktreePreservation } from "../../modules/repositories/worktree-preservation.mjs";
import { inventoryWorktree, listWorktreeSnapshots, restoreWorktreeSnapshot } from "../../modules/repositories/worktree-snapshot.mjs";
import { discoverInstances } from "../../modules/developer-runtime/discovery.mjs";
import { describeSessions, identifyAgentSessions } from "../../modules/developer-runtime/agent-sessions.mjs";
import { stopCheckoutServers } from "../../modules/developer-runtime/stop.mjs";
import { callerProcessIds } from "../../modules/developer-runtime/process-ancestry.mjs";
import { findProjectRoot, mainCheckoutPath, resolveGitDir } from "../../modules/repositories/identity.mjs";
import { branchesInUse, linkedWorktrees, worktreeCheckedOutAt } from "../../modules/repositories/worktree-inventory.mjs";
import { commitTime, defaultLandingBase, inspectBranchLanding, isBaseBranch, sameRef, shortBranchName } from "../../modules/repositories/worktree-landed.mjs";
import { clearLostRegistrations, commitsMissingFrom, sweepUnregisteredFolders } from "../../modules/repositories/worktree-leftovers.mjs";
import { isAppManagedWorktreePath } from "../../modules/repositories/worktree-spare.mjs";
import { readProofTimes, writeProofTimes } from "../../modules/repositories/landing-proof-times.mjs";
import { gitWritePaths, unwritablePaths } from "../../modules/repositories/sandbox-access.mjs";
import { isInside, pathOnDisk } from "../../modules/repositories/empty-folders.mjs";
import { checkWorktreeRemoval, isCurrentCheckout } from "../../modules/repositories/worktree-guards.mjs";
import { removeLandedBranch, removeWorktree, retryBranchRetirement } from "../../modules/repositories/worktree-removal.mjs";
import { withCleanupLock } from "../../modules/repositories/worktree-cleanup-lock.mjs";
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { checkoutRootsFor, loadRegistry, repositoryRecordFor } from "../../modules/repositories/registry.mjs";
import { activeWorktreeNames, findPlanAbsorbingCommit, findPlanWorktree, needsWorktreeFolder, plansByWorktree, worktreeFolder } from "./worktree-policy.mjs";
import { previewWorktreeDiscard, applyWorktreeDiscard, discardBlocker, sessionsHold } from "../../modules/repositories/worktree-discard.mjs";
import { legacyRecovery, restoreLegacyBackup, legacyRecoveryCount } from "../../modules/repositories/worktree-legacy-recovery.mjs";
import { closedWrapUpCommand, worktreeFor } from "../../modules/delivery/merged-change.mjs";
import { pullRequestPhrase, readWorktreePullRequests, standingOf } from "./worktree-pull-requests.mjs";
import { STATE_ROOT } from "./paths.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";

// `baseRef` names the full ref landing is checked against, for a caller that already chose one (a
// wrap-up that could not update the local base checks the remote branch instead). `exactName` makes
// `remove` match only a worktree's administrative name, never another worktree's branch;
// `branchOnly` makes it match only a worktree's branch, never another worktree's name. `landedTip`
// is a tip the caller proved merged (a fast-forward), rechecked against the same base.
// `retryRecord` ({ id, branch, tip, absent }) binds a pending-retirement retry to the record the caller
// checked: any other record, read again under the lock, is kept.
//
// Without `remove` or `plan` this is the automatic sweep of every linked worktree. Three options apply
// only to it: `detachedBranches: false` leaves landed branches that have no worktree alone; `budgetMs`
// starts no landing proof and no removal once that much time has passed, checking the worktrees proven
// longest ago first; `clock` is the time both the budget and the day's wait after landing read. A sweep
// without `budgetMs` also asks the Git host, once, which unlanded branches have an idle or closed pull
// request; the answer only changes what a kept row says. `providers` replaces the shipped hosts (tests).
export async function cleanupWorktrees({ cwd = process.cwd(), stateRoot = STATE_ROOT, apply = false, plan = null, base = "main", baseRef = null, remove = null, exactName = false, branchOnly = false, landedTip = null, retryRecord = null, confirm = false, currentPath = cwd, discover = discoverInstances, callerPids = null, detachedBranches = true, budgetMs = null, clock = Date.now, providers } = {}) {
  const startedAt = clock();
  const mainPath = mainCheckout(cwd);
  if (!mainPath) throw new Error("a non-bare Git checkout is required");
  const gitDir = path.join(mainPath, ".git");
  const record = repositoryRecordFor(loadRegistry({ stateRoot }), mainPath);
  const worktreeRoot = worktreeFolder(mainPath, record);
  const scopedName = plan ? findPlanWorktree(mainPath, plan) : null;
  const recorded = plan ? findPlanAbsorbingCommit(mainPath, plan) : null;
  // A plan closes against the local base branch, so its cleanup checks landing there too. The
  // absorbing commit is often still unpushed when /plan-close runs, and `origin/HEAD` would miss it.
  const landingBase = baseRef || (plan ? `refs/heads/${base}` : null);
  if (plan && !scopedName) throw new Error(`plan not found or has no worktree: ${plan}`);
  const retrySelector = remove || scopedName;
  if (remove && !confirm) throw new Error("confirmed removal requires --confirm");
  const selects = (item, selector) => (!branchOnly && item.name === selector) || (!exactName && item.branch === selector);
  if (retrySelector && !linkedWorktrees(gitDir).some((item) => !item.prunable && selects(item, retrySelector))) {
    const retry = async () => [{ ...await retryBranchRetirement(mainPath, retrySelector, { apply, stateRoot, expect: retryRecord }), legacyRecoveryPending: await legacyRecoveryCount(mainPath) }];
    if (!apply) return retry();
    const locked = await withCleanupLock(stateRoot, retry, { repositoryPath: mainPath });
    return locked.locked ? [{ action: "kept", reason: CLEANUP_RUNNING }] : locked.result;
  }
  const sweep = !retrySelector;
  const folders = sweep ? sweepFolders(mainPath, worktreeRoot) : [];
  if (sweep && apply) {
    // A sandbox that blocks one of these would otherwise stop a removal halfway.
    const blocked = unwritablePaths([...gitWritePaths(mainPath, { worktrees: true, common: true }).paths, ...folders, path.join(stateRoot, "worktree-cleanup")]);
    if (blocked.length) return [{ action: "skipped", reason: `cannot write ${blocked.join(", ")}` }];
  }
  const context = {
    mainPath, record, gitDir, stateRoot, apply, sweep, currentPath, worktreeRoot, landingBase, recorded, landedTip, clock,
    kind: remove ? "confirmed" : "automatic",
    outOfTime: () => budgetMs !== null && clock() - startedAt >= budgetMs,
    runningPaths: serverLookup(discover, callerPids),
  };
  const action = async () => {
    const rows = [];
    context.activePlans = activeWorktreeNames(mainPath);
    if (sweep) {
      rows.push(...await clearLostRegistrations(mainPath, { folders, apply, stateRoot, claims: context.activePlans, baseRef: landingBase }));
      rows.push(...sweepUnregisteredFolders(mainPath, { folders, apply }));
    }
    context.plans = plansByWorktree(mainPath);
    const worktrees = linkedWorktrees(gitDir);
    // Asked once, by the first row that needs it: most sweeps of a tidy repo need no answer.
    let pullRequests = null;
    if (sweep && budgetMs === null) context.pullRequests = () => pullRequests ??= readWorktreePullRequests(mainPath, worktrees.map((item) => item.branch).filter(Boolean), { stateRoot, providers });
    const reported = new Set(rows.filter((row) => row.kind === "registration").map((row) => row.name));
    const proofTimes = context.proofTimes = sweep ? readProofTimes(stateRoot, mainPath) : {};
    const queue = worktrees.filter((item) => sweep ? !item.prunable && !reported.has(item.name) : (!scopedName || item.name === scopedName) && (!remove || selects(item, remove)));
    if (budgetMs !== null) queue.sort((a, b) => (proofTimes[a.name] ?? 0) - (proofTimes[b.name] ?? 0));
    for (const worktree of queue) {
      if (context.outOfTime()) { rows.push(notChecked(worktree)); continue; }
      let row;
      try { row = await cleanupWorktree(context, worktree); }
      catch (error) {
        // One worktree that cannot be checked must not stop a sweep of the others.
        if (!sweep) throw error;
        row = { path: worktree.path, name: worktree.name, branch: worktree.branch, state: "unknown", eligible: false, action: "failed", reason: error.message };
      }
      rows.push(row);
    }
    if (sweep && apply) {
      const listed = new Set(linkedWorktrees(gitDir).map((item) => item.name));
      writeProofTimes(stateRoot, mainPath, Object.fromEntries(Object.entries(proofTimes).filter(([name]) => listed.has(name))));
    }
    if (sweep && detachedBranches) rows.push(...await cleanupDetachedBranches(mainPath, { apply, stateRoot }));
    const pending = await legacyRecoveryCount(mainPath);
    if (!rows.length && pending) return [{ legacyRecoveryPending: pending }];
    return rows.map((row) => ({ ...row, legacyRecoveryPending: pending }));
  };
  if (!apply && !remove) return action();
  const lock = await withCleanupLock(stateRoot, action, { repositoryPath: mainPath });
  return lock.locked ? [{ action: "kept", reason: CLEANUP_RUNNING }] : lock.result;
}

export const CLEANUP_RUNNING = "cleanup already running";
export const PULL_REQUESTS_UNREAD = "pull requests could not be read, so idle and closed ones are not named";

// Where the sweep looks for lost registrations and unregistered folders: the worktree folder, and the
// one the desktop app keeps its own worktrees in. No registered worktree in the app's is removed.
function sweepFolders(mainPath, worktreeRoot) {
  let appFolder = null;
  try { appFolder = fs.realpathSync(path.join(mainPath, ".claude", "worktrees")); } catch { /* The app made none here. */ }
  const folders = [...new Set([worktreeRoot, appFolder].filter(Boolean))];
  return folders.filter((folder) => !folders.some((other) => isInside(folder, other)));
}

// The worktrees with a running dev server. Looking takes about two seconds, so nothing looks until a
// worktree has passed every other check. That first answer is shared; `fresh` looks again.
function serverLookup(discover, callerPids) {
  let callers;
  let first;
  const look = async () => {
    callers ??= new Set(callerPids ?? await callerProcessIds());
    return runningPaths(discover, callers);
  };
  return ({ fresh = false } = {}) => fresh ? look() : (first ??= look());
}

function notChecked(worktree) {
  return { path: worktree.path, name: worktree.name, branch: worktree.branch, state: "unknown", eligible: false, action: "not-checked", reason: "time limit" };
}

// Checks one worktree and, when `apply` allows it, removes it. Returns its report row.
async function cleanupWorktree(context, worktree) {
  const { mainPath, kind, sweep, landingBase, recorded, landedTip, activePlans } = context;
  if (sweep && isBaseBranch(worktree.branch, landingBase ?? await defaultLandingBase((args) => runGitProcess(mainPath, args)))) {
    return { path: worktree.path, name: worktree.name, branch: worktree.branch, state: "base branch", eligible: false, action: "kept", reason: "the base branch is checked out there" };
  }
  const surveyTip = await worktreeTip(mainPath, worktree);
  if (context.outOfTime()) return notChecked(worktree);
  // Recorded whatever the proof finds, and before it: a slow one must not hold up the others on every run.
  context.proofTimes[worktree.name] = context.clock();
  const preservation = await assessWorktreePreservation(worktree.path, { branch: worktree.branch, base: landingBase, recorded, landedTip });
  if (!preservation.landing && worktree.branch && context.outOfTime()) return notChecked(worktree);
  const landing = preservation.landing || (worktree.branch ? await inspectBranchLanding(mainPath, worktree.branch, { base: landingBase, recorded }) : { landed: false, reason: "detached" });
  const preserved = preservation.state === "preserved";
  const landedAt = sweep && landing.landed ? await commitTime(mainPath, preservation.evidenceCommit || landing.absorbingCommit) : undefined;
  const lastCommitAt = sweep && landing.landed ? await commitTime(mainPath, surveyTip) : undefined;
  const checkedOutAt = sweep ? worktreeCheckedOutAt(context.gitDir, worktree.name) : undefined;
  const checkRemoval = async ({ item = worktree, plans = activePlans, ...options } = {}) => {
    const verdict = await checkWorktreeRemoval({
      worktree: item, kind, landed: landing.landed, base: landing.base ?? landingBase, worktreeRoot: context.worktreeRoot, mainPath, currentPath: context.currentPath,
      // A worktree named with --remove and --confirm may be the one this command runs from: that is
      // how an agent session cleans up its own merged worktree. The automatic sweep never takes it.
      allowCurrent: kind === "confirmed",
      activePlan: plans.has(item.name), preservationEvidence: preserved, landedAt, lastCommitAt, checkedOutAt, now: context.clock(), ...options,
    });
    // An unreadable store claims every worktree, so no plan may be behind this one.
    return plans.unreadable && verdict.reason === "plan not closed" ? { ...verdict, reason: "plans store unreadable" } : verdict;
  };
  let guard = await checkRemoval();
  if (!preserved) {
    const reason = preservation.reason || "preservation unknown";
    guard = { ...guard, ok: false, reason: sweep ? reason : `${reason}; use roborepo git worktrees discard-preview for explicit loss preview` };
  }
  const row = {
    path: worktree.path, name: worktree.name, branch: worktree.branch, action: "kept",
    state: landing.landed ? "landed" : ["not absorbed", "no own work"].includes(landing.reason) ? "not landed" : "unknown",
    eligible: guard.ok, warning: guard.warning,
    reason: landing.reason === "scan unavailable" && !preservation.limitReached ? "landed scan unavailable" : guard.reason,
    landingEvidence: landing.landed ? (landing.reused ? "reused" : "scanned") : null, landedAt: landedAt ?? null,
    preservation: preservation.state, assessedTip: preservation.tip || surveyTip, assessedBase: preservation.baseCommit || null, evidenceCommit: preservation.evidenceCommit || null,
    remainingPaths: preservation.remainingPaths || [], blockingPaths: preservation.blockingPaths || [], leftoverPaths: [],
    cleanupWarnings: preservation.cleanupWarnings || landing.cleanupWarnings || [], outcomes: [],
  };
  if (sweep && !guard.ok) await describeKept(context, { worktree, row, preservation, landing, checkRemoval });
  if (!guard.ok) return row;
  // Finding servers and removing count as one step, so a removal the limit allows always finishes.
  if (context.apply && context.outOfTime()) return { ...row, ...notChecked(worktree), state: row.state };
  if ((await context.runningPaths()).has(pathOnDisk(worktree.path))) return Object.assign(row, { eligible: false, reason: "dev server running" });
  if (context.apply) await removeAssessed(context, { worktree, row, preservation, surveyTip, checkRemoval });
  return row;
}

// Removes a worktree every check passed, after repeating each check that another process can change.
async function removeAssessed(context, { worktree, row, preservation, surveyTip, checkRemoval }) {
  const { mainPath, gitDir, kind, stateRoot, worktreeRoot } = context;
  const keep = (reason) => Object.assign(row, { eligible: false, reason });
  if (preservation.fingerprint) {
    const current = await inventoryWorktree(worktree.path).catch(() => null);
    const baseState = preservation.baseCommit ? await runGitProcess(mainPath, ["rev-parse", preservation.baseRef]) : null;
    if (current?.fingerprint !== preservation.fingerprint || (baseState && (!baseState.ok || baseState.stdout.trim() !== preservation.baseCommit))) return keep("state changed after assessment");
  }
  const running = await context.runningPaths({ fresh: true });
  const fresh = linkedWorktrees(gitDir).find((item) => item.name === worktree.name);
  const freshTip = fresh ? await worktreeTip(mainPath, fresh) : null;
  if (!fresh || fresh.path !== worktree.path || fresh.branch !== worktree.branch || !freshTip || freshTip !== surveyTip) return keep("Git state changed after survey");
  const rechecked = await checkRemoval({ item: fresh, plans: activeWorktreeNames(mainPath), running: running.has(pathOnDisk(fresh.path)), ...(context.sweep ? { checkedOutAt: worktreeCheckedOutAt(gitDir, fresh.name) } : {}) });
  if (!rechecked.ok) return keep(rechecked.reason);
  const baseEvidence = preservation.baseCommit ? { ref: preservation.baseRef, commit: preservation.baseCommit } : null;
  // Step out of the worktree before removing it: Windows refuses to delete a folder a
  // process is standing in, and nothing after this should run from a deleted folder.
  const fromInside = isCurrentCheckout(fresh.path, process.cwd());
  if (fromInside) process.chdir(mainPath);
  const result = await removeWorktree(mainPath, fresh, { kind, stateRoot, tip: freshTip, baseEvidence, worktreeRoot, authority: { scope: "proof", fingerprint: preservation.fingerprint, evidenceCommit: preservation.evidenceCommit } });
  row.outcomes.push(...(result.outcomes || []));
  row.leftoverPaths = result.leftoverPaths || [];
  if (result.entry?.branchDeleted === false) row.retryCommand = `roborepo git worktrees cleanup --remove ${fresh.name} --confirm --apply`;
  row.action = result.ok ? "removed" : result.kept ? "kept" : "failed";
  if (result.kept) row.eligible = false;
  row.reason = result.reason || null;
  if (fromInside && result.ok) row.removedCurrent = true;
  return row;
}

// Adds what a kept worktree's reader needs to act: its plan, how many commits the base lacks, whether
// only a missing worktree folder keeps it, and the one step that would free it.
async function describeKept(context, { worktree, row, preservation, landing, checkRemoval }) {
  const plan = context.plans.get(worktree.name) ?? null;
  row.plan = plan ? { id: plan.id, lifecycle: plan.lifecycle } : null;
  row.base = shortBranchName(preservation.baseRef ?? landing.base);
  // "no own work" reads the reflog, which expires and starts empty for a branch made from someone
  // else's, so it does not mean the base holds the branch's commits.
  if (row.state === "not landed") row.unmergedCommits = await commitsMissingFrom(context.mainPath, preservation.baseRef ?? landing.base, worktree.branch);
  row.hasLocalFiles = preservation.hasLocalContent ?? null;
  if (row.state === "not landed" && row.unmergedCommits !== 0) await describePullRequest(context, { worktree, row });
  const appMade = isAppManagedWorktreePath(worktree.path);
  if (!appMade && preservation.state === "preserved" && needsWorktreeFolder(context.mainPath, context.record, worktree)) {
    const inside = await checkRemoval({ worktreeRoot: path.dirname(worktree.path) });
    row.needsFolder = inside.ok;
    if (!inside.ok) row.reason = inside.reason;
  }
  row.nextStep = context.activePlans.unreadable || worktree.locked || isCurrentCheckout(worktree.path, context.currentPath) ? null
    : freeingStep({ worktree, plan, row, landing, mainPath: context.mainPath, base: await nonDefaultBase(context), inFolder: Boolean(context.worktreeRoot && isInside(worktree.path, context.worktreeRoot)) });
  if (row.nextStep?.command.startsWith(DISCARD_PREVIEW)) {
    row.discardBlocker = await discardBlocker({ worktree, mainPath: context.mainPath, currentPath: context.currentPath });
    if (row.discardBlocker) row.nextStep = null;
  }
}

// Adds the branch's pull request when nothing is moving it: `standing` is "idle" or "closed".
async function describePullRequest({ mainPath, pullRequests, clock }, { worktree, row }) {
  if (!pullRequests || !worktree.branch) return;
  const { statuses, unread, staleDays } = await pullRequests();
  if (unread) row.pullRequestUnread = true;
  const pullRequest = statuses.get(worktree.branch);
  if (!pullRequest) return;
  // A commit not pushed yet is activity the host cannot see.
  const lastCommitAt = await commitTime(mainPath, row.assessedTip);
  row.pullRequest = { number: pullRequest.number, url: pullRequest.url, state: pullRequest.state, ...standingOf(pullRequest, { lastCommitAt, staleDays, now: clock() }) };
}

const DISCARD_PREVIEW = "roborepo git worktrees discard-preview";

// The base this sweep checked, when a discard preview would not pick it by itself.
async function nonDefaultBase({ mainPath, landingBase }) {
  return landingBase && landingBase !== await defaultLandingBase((args) => runGitProcess(mainPath, args)) ? landingBase : null;
}

function freeingStep({ worktree, plan, row, landing, mainPath, base, inFolder }) {
  // Only a plan in review can be closed; an active one is reviewed first.
  // A plan in review has commits of its own, so when the base lacks none of them it was fast-forwarded.
  const merged = landing.landed || (plan?.lifecycle === "review" && row.unmergedCommits === 0);
  if (plan?.unfinished) return merged ? { command: `/plan-${plan.lifecycle === "active" ? "review" : "close"} ${plan.id}`, note: plan.nextAction } : null;
  if (!inFolder || row.preservation === "preserved") return null;
  const preview = (scope) => ({ command: `${DISCARD_PREVIEW} ${shellQuote(worktree.name)} --scope ${scope}${base ? ` --base ${shellQuote(base)}` : ""}`, note: null });
  if (landing.reason === "no own work" && row.unmergedCommits === 0) return preview("all");
  if (landing.landed) return row.preservation === "remaining" ? preview("leftovers") : null;
  // An archived plan's closed pull request keeps its commits, so the closed wrap-up can drop the branch
  // too, the step `/plan-archive` takes. It removes the branch's first checkout, so it is named only
  // when that checkout is this one: a branch checked out twice keeps the worktree-specific preview.
  const closedTargetsThis = worktree.branch && worktreeFor(mainPath, { branch: worktree.branch })?.name === worktree.name;
  if (plan?.lifecycle === "archived" && row.pullRequest?.state === "closed" && closedTargetsThis) return { command: closedWrapUpCommand(worktree.branch), note: null };
  return (plan?.lifecycle === "archived" || row.pullRequest?.standing === "closed") && worktree.branch ? preview("all --keep-branch") : null;
}

// Why the sweep kept a worktree, and the step that frees it, as one phrase for a person to read.
export function keptPhrase(row) {
  if (row.nextStep?.command.startsWith("/plan-")) return `landed, waiting on ${row.nextStep.command}${row.nextStep.note ? ` (${row.nextStep.note.replace(/\.$/, "")})` : ""}`;
  const commits = row.unmergedCommits ? `${row.unmergedCommits} commit${row.unmergedCommits === 1 ? "" : "s"} not in ${row.base ?? "the base branch"}` : null;
  const pullRequest = pullRequestPhrase(row.pullRequest);
  if (row.plan && ["active", "review"].includes(row.plan.lifecycle) && row.state === "not landed") return [`open plan ${row.plan.id}`, commits ?? (row.unmergedCommits === 0 ? "nothing committed yet, or already merged" : row.reason), pullRequest].filter(Boolean).join(", ");
  const why = row.kind === "folder" ? `${row.reason}${row.remainingPaths.length ? `: ${row.remainingPaths.slice(0, 3).join(", ")}` : ""}${row.remainingPaths.length > 3 ? ", …" : ""}`
    : row.movedTo ? `${row.reason}; to reconnect it, run git worktree repair ${shellQuote(row.movedTo)}`
    : row.kind === "registration" ? [row.reason, commits].filter(Boolean).join("; ")
      : row.reason === "no own work" && row.unmergedCommits === 0 ? (row.hasLocalFiles ? `no commits ${row.base} lacks, but uncommitted files` : "never used, or already merged")
        : row.state === "landed" && row.preservation === "remaining" ? `landed, but local files are not all in ${row.base} (${row.reason})`
          : row.state === "landed" && row.preservation === "unknown" ? `landed, but its local files could not be checked (${row.reason})`
            : [row.plan?.lifecycle === "archived" ? "archived plan" : null, commits ?? row.reason, pullRequest].filter(Boolean).join(", ");
  if (row.discardBlocker) return `${why}; RoboRepo cannot discard it (${row.discardBlocker})`;
  return row.nextStep ? `${why}; to free it, run ${row.nextStep.command}` : why;
}

function mainCheckout(cwd) {
  const projectRoot = findProjectRoot(cwd);
  const git = projectRoot ? resolveGitDir(projectRoot) : null;
  if (!git || path.basename(git.commonDir) !== ".git") return null;
  const main = path.dirname(git.commonDir);
  return resolveGitDir(main)?.commonDir === git.commonDir ? main : null;
}

// `callers` is this command's own process chain (see process-ancestry.mjs): the agent session that
// runs cleanup from a worktree is not a dev server keeping that worktree alive.
async function runningPaths(discover, callers) {
  const result = await discover();
  if (!Array.isArray(result?.instances)) throw new Error("running process discovery unavailable; the worktree was kept");
  return new Set(result.instances.filter((instance) => !callers.has(instance.process?.pid)).map((instance) => instance.project?.projectRoot).filter(Boolean).map(pathOnDisk));
}

// Discovery returns one record per listener, with the pid under `process` and the port under `bind`;
// a server listening on several ports is one entry here.
function checkoutServers(instances, checkoutPath, callers = new Set()) {
  const checkout = pathOnDisk(checkoutPath);
  const byPid = new Map();
  for (const instance of instances) {
    const pid = instance.process?.pid;
    if (!instance.project?.projectRoot || pathOnDisk(instance.project.projectRoot) !== checkout || callers.has(pid)) continue;
    const server = byPid.get(pid) ?? { pid, ports: [] };
    if (instance.bind?.port != null && !server.ports.includes(instance.bind.port)) server.ports.push(instance.bind.port);
    byPid.set(pid, server);
  }
  return [...byPid.values()];
}

// The refusal for a discard preview while an agent session listens from the worktree, or null. A
// preview lists what the discard would stop, and a session is never stopped.
async function heldBySessions(servers, identify = identifyAgentSessions) {
  const agents = await identify(servers.map((server) => server.pid));
  const sessions = servers.filter((server) => agents.get(server.pid)).map((server) => ({ ...server, agent: agents.get(server.pid) }));
  if (!sessions.length) return null;
  const reason = sessionsHold(sessions);
  return { action: "kept", eligible: false, reason, blockers: [reason] };
}

async function worktreeTip(mainPath, worktree) {
  const result = await runGitProcess(mainPath, ["rev-parse", worktree.branch ? `refs/heads/${worktree.branch}` : worktree.detachedCommit]);
  return result.ok ? result.stdout.trim() : null;
}

async function cleanupDetachedBranches(mainPath, { apply, stateRoot }) {
  const refs = await runGitProcess(mainPath, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  if (!refs.ok) return [];
  const gitDir = path.join(mainPath, ".git");
  const occupied = branchesInUse(gitDir);
  const current = await runGitProcess(mainPath, ["symbolic-ref", "--short", "HEAD"]);
  if (current.ok) occupied.push(current.stdout.trim());
  const base = await defaultLandingBase((args) => runGitProcess(mainPath, args));
  if (!base) return []; // Without a known base nothing marks the default branch, so nothing is deleted.
  const kept = (name) => isBaseBranch(name, base) || occupied.some((item) => sameRef(item, name));
  const rows = [];
  for (const branch of refs.stdout.trim().split("\n").filter((name) => name && !kept(name))) {
    const landing = await inspectBranchLanding(mainPath, branch, { base });
    if (!landing.landed) continue;
    const row = { cleanupWarnings: landing.cleanupWarnings || [], path: null, name: null, branch, state: "landed", eligible: true, reason: null, action: "kept" };
    if (apply) {
      const fresh = await runGitProcess(mainPath, ["rev-parse", `refs/heads/${branch}`]);
      if (!fresh.ok || fresh.stdout.trim() !== landing.tip || branchesInUse(gitDir).some((name) => sameRef(name, branch))) {
        row.action = "kept"; row.reason = "Git state changed after survey";
      } else {
        const result = await removeLandedBranch(mainPath, branch, { stateRoot, tip: landing.tip });
        row.action = result.ok ? "removed" : "failed";
        row.reason = result.reason || null;
      }
    }
    rows.push(row);
  }
  return rows;
}

export async function worktreeCleanupCommand(args) {
  const options = { apply: false, confirm: false, json: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["--plan", "--base", "--remove", "--current"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      options[arg === "--current" ? "currentPath" : arg.slice(2)] = value;
    }
    else if (["--apply", "--confirm", "--json"].includes(arg)) options[arg.slice(2)] = true;
    else throw new Error(`unknown cleanup option: ${arg}`);
  }
  const rows = await cleanupWorktrees(options);
  if (options.json) console.log(JSON.stringify(rows, null, 2));
  // A dry run keeps everything; name the rows `--apply` would remove so they read differently from
  // rows a guard blocked.
  else for (const row of rows) {
    if (!row.action) continue;
    const action = row.action === "kept" && row.eligible ? "eligible" : row.action;
    const cleared = row.kind === "registration" && (row.action === "removed" || row.eligible);
    // The same run deletes the branch too when it proves landed, and that row speaks for its commits.
    const branchGone = rows.some((other) => !other.kind && other.branch === row.branch && other.action === "removed");
    const detail = [cleared ? `only its registration${row.unmergedCommits && !branchGone ? `; branch ${row.branch} holds ${keptPhrase(row)}` : ""}` : null,
      row.action === "kept" && row.reason && !options.remove && !options.plan ? keptPhrase(row) : row.reason,
      row.leftoverPaths?.length ? `left in the folder: ${row.leftoverPaths.join(", ")}` : null].filter(Boolean).join("; ");
    console.log(`${row.branch || row.name || "worktree"}: ${action} (${row.state || "unknown"})${detail ? ` — ${detail}` : ""}`);
  }
  if (!options.json && rows.some((row) => row.pullRequestUnread)) console.log(PULL_REQUESTS_UNREAD);
  if (!options.json && rows.some((row) => row.removedCurrent)) console.log("This shell's folder was the removed worktree; cd elsewhere before running more commands.");
  if (!options.json && rows[0]?.legacyRecoveryPending) console.log(`Legacy recovery pending: ${rows[0].legacyRecoveryPending}; run roborepo git worktrees legacy-recovery`);
  if (options.apply && ((options.remove && rows.some((row) => row.action !== "removed")) || rows.some((row) => ["failed", "skipped"].includes(row.action)))) process.exitCode = 1;
  return rows;
}

// Portal and CLI use the same assessment and one-use authority.
export async function previewRepositoryWorktree({ repositoryId, branch, stateRoot = STATE_ROOT, discover = discoverInstances, identify = identifyAgentSessions }) {
  const { main, worktree } = repositoryWorktree(repositoryId, branch, stateRoot);
  const found = await discover();
  if (!Array.isArray(found?.instances)) return { action: "kept", eligible: false, reason: "server discovery unavailable" };
  const servers = checkoutServers(found.instances, worktree.path);
  const held = await heldBySessions(servers, identify);
  if (held) return held;
  const result = await previewWorktreeDiscard({ mainPath: main, repositoryId, worktree, stateRoot, servers, activePlans: () => activeWorktreeNames(main) });
  if (result.target) { const { path: privatePath, repositoryPath, ...target } = result.target; result.target = target; }
  return result;
}

export async function removeRepositoryWorktree({ repositoryId, branch, receipt, stateRoot = STATE_ROOT, stop = stopCheckoutServers }) {
  const { main, worktree } = repositoryWorktree(repositoryId, branch, stateRoot);
  return applyWorktreeDiscard({ mainPath: main, repositoryId, worktree, receipt, stateRoot, stop, worktreeRoot: worktreeFolder(main, loadRegistry({ stateRoot }).repositories[repositoryId]), activePlans: () => activeWorktreeNames(main) });
}

// Home's Stop Server: SIGTERM the dev servers listening from one worktree. An agent session there is
// left alone and does not keep the servers running: stopping them is what the person asked for.
export async function stopRepositoryWorktreeServers({ repositoryId, branch, stateRoot = STATE_ROOT, stop = stopCheckoutServers }) {
  const { worktree } = repositoryWorktree(repositoryId, branch, stateRoot);
  const result = await stop(worktree.path);
  if (result.ok && result.sessions?.length && !result.servers.length) return { action: "kept", reason: `no dev server is running there; ${describeSessions(result.sessions)}, and RoboRepo never stops one` };
  return result.ok
    ? { action: "stopped", stopped: result.servers.filter((server) => server.result === "stopped").length, reason: null }
    : { action: "kept", reason: serversStillRunning(result) };
}

function repositoryWorktree(repositoryId, branch, stateRoot) {
  if (typeof branch !== "string" || !branch) throw new Error("a worktree branch is required");
  const main = repositoryMainCheckout(repositoryId, stateRoot);
  const worktree = linkedWorktrees(path.join(main, ".git")).find((item) => item.branch === branch || item.name === branch);
  if (!worktree || worktree.prunable) throw new Error(`worktree not found: ${branch}`);
  return { main, worktree };
}

function serversStillRunning(result) {
  const pids = result.servers.filter((server) => ["still-running", "failed"].includes(server.result)).map((server) => server.pid);
  return `${pids.length === 1 ? "a server" : `${pids.length} servers`} did not stop (pid ${pids.join(", ")})`;
}

export function repositoryMainCheckout(repositoryId, stateRoot = STATE_ROOT) {
  const registry = loadRegistry({ stateRoot });
  if (!registry.repositories?.[repositoryId]) throw new Error("unknown repository");
  const main = mainCheckoutPath(checkoutRootsFor(registry, repositoryId).map((root) => root.path));
  if (!main) throw new Error("main checkout unavailable");
  return main;
}

export async function worktreeArchiveCommand(args) {
  const action = args[0];
  const options = { apply: false, confirm: false, json: false };
  const positional = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (["--apply", "--confirm", "--json"].includes(arg)) options[arg.slice(2)] = true;
    else if (arg === "--destination") {
      options.destination = args[++i];
      if (!options.destination || options.destination.startsWith("--")) throw new Error("--destination needs a path");
    } else if (arg.startsWith("--")) throw new Error(`unknown option: ${arg}`);
    else positional.push(arg);
  }
  let result;
  if (action === "archives") {
    if (options.apply || options.confirm || positional.length || options.destination) throw new Error("archives is read-only");
    result = await listWorktreeSnapshots(process.cwd());
  } else if (action === "restore") {
    if (positional.length !== 1 || !options.destination) throw new Error("restore requires an archive id and --destination");
    result = await (positional[0].startsWith("refs/roborepo/abandoned/") ? restoreLegacyBackup : restoreWorktreeSnapshot)(process.cwd(), positional[0], options.destination, options);
  } else throw new Error(`unknown archive action: ${action}`);
  console.log(JSON.stringify(result, null, 2));
  if (options.apply && (Array.isArray(result) ? result.some((row) => row.action !== "removed") : !result.ok)) process.exitCode = 1;
  return result;
}

// The preview and the delete are two commands because a harness's ask rule outranks its allow rule:
// one ask on `discard` would cover the preview too, and stop the owner for a read. `discard-preview`
// deletes nothing and is allowed; `discard` deletes only with a receipt the preview issued, and asks.
export async function worktreeDiscardPreviewCommand(args) {
  const options = parseDiscardArgs(args);
  if (options.apply || options.receipt) throw new Error("discard-preview deletes nothing; apply its receipt with `roborepo git worktrees discard <branch-or-name> --receipt <id> --apply`");
  const { main, worktree } = resolveDiscardTarget(options);
  if (options.plan && options.scope === "all") throw new Error("--plan cannot authorize all scope");
  if (!options.plan && !options.scope) throw new Error("discard-preview requires --scope leftovers|all");
  const found = await discoverInstances();
  if (!Array.isArray(found?.instances)) throw new Error("server discovery unavailable");
  const servers = checkoutServers(found.instances, worktree.path, await callerProcessIds());
  const result = await heldBySessions(servers) ?? await previewWorktreeDiscard({
    ...discardContext(main, worktree), servers,
    scope: options.plan ? "leftovers" : options.scope, base: options.base || (options.plan ? "refs/heads/main" : null), keepBranch: Boolean(options.keepBranch),
  });
  if (result.receipt) result.discardCommand = discardCommandFor(options, result.receipt);
  // `--keep-branch` keeps the commits here, so there is nothing for the closed cleanup to add.
  const closedCommand = options.plan || options.keepBranch ? null : await closedCommandFor(main, worktree.branch);
  if (closedCommand) result.closedCommand = closedCommand;
  console.log(JSON.stringify(result, null, 2));
  if (!result.receipt) process.exitCode = 1;
  return result;
}

// The wrap-up that removes `branch` without asking once it proves the closed pull request keeps its
// commits, or null when the branch's pull request is not closed or the host does not answer.
export async function closedCommandFor(mainPath, branch, { stateRoot = STATE_ROOT, providers } = {}) {
  if (!branch) return null;
  const { statuses } = await readWorktreePullRequests(mainPath, [branch], { stateRoot, providers });
  return statuses.get(branch)?.state === "closed" ? closedWrapUpCommand(branch) : null;
}

// The discard command a preview prints, quoted for the shell: a branch such as `feature/a&b` would
// otherwise split it into two commands.
export function discardCommandFor({ plan, selector }, receipt) {
  const target = plan ? `--plan ${shellQuote(plan)}` : shellQuote(selector);
  return `roborepo git worktrees discard ${target} --receipt ${shellQuote(receipt)} --apply`;
}

export async function worktreeDiscardCommand(args) {
  const options = parseDiscardArgs(args);
  if (!options.receipt || !options.apply) {
    throw new Error("discard deletes only with a receipt: run `roborepo git worktrees discard-preview <branch-or-name> --scope leftovers|all` (or `--plan <id>`), review it, then run the discard command it prints");
  }
  if (options.scope || options.base || options.keepBranch) throw new Error("apply uses the receipt's scope, base, and --keep-branch choice");
  const { main, worktree } = resolveDiscardTarget(options);
  const result = await applyWorktreeDiscard({
    ...discardContext(main, worktree), receipt: options.receipt, requiredScope: options.plan ? "leftovers" : null, stop: stopCheckoutServers,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.action !== "removed") process.exitCode = 1;
  return result;
}

function resolveDiscardTarget(options) {
  const main = mainCheckout(process.cwd());
  if (!main) throw new Error("a non-bare Git checkout is required");
  const selector = options.plan ? findPlanWorktree(main, options.plan, { completed: true }) : options.selector;
  if (!selector) throw new Error("a worktree selector or --plan is required");
  // The commands RoboRepo prints use the administrative name, which can also be another worktree's branch.
  const worktrees = linkedWorktrees(path.join(main, ".git"));
  const worktree = worktrees.find((item) => item.name === selector) ?? worktrees.find((item) => item.branch === selector);
  if (!worktree) throw new Error(`worktree not found: ${selector}`);
  return { main, worktree };
}

function discardContext(main, worktree) {
  return { mainPath: main, repositoryId: main, worktree, stateRoot: STATE_ROOT, currentPath: process.cwd(), worktreeRoot: worktreeFolder(main, repositoryRecordFor(loadRegistry({ stateRoot: STATE_ROOT }), main)), activePlans: () => activeWorktreeNames(main) };
}

function parseDiscardArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["--scope", "--base", "--plan", "--receipt"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = value;
    } else if (["--apply", "--json"].includes(arg)) options[arg.slice(2)] = true;
    else if (arg === "--keep-branch") options.keepBranch = true;
    else if (arg.startsWith("--") || options.selector) throw new Error(`unknown discard argument: ${arg}`);
    else options.selector = arg;
  }
  if (options.plan && options.selector) throw new Error("choose a selector or --plan");
  return options;
}

export async function worktreeLegacyRecoveryCommand(args) {
  const options = { discard: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["--discard", "--approve"].includes(arg)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`);
      if (arg === "--discard") options.discard.push(value); else options.approve = value;
    } else if (["--apply", "--json"].includes(arg)) options[arg.slice(2)] = true;
    else throw new Error(`unknown legacy-recovery argument: ${arg}`);
  }
  const result = await legacyRecovery(process.cwd(), options);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
  return result;
}
