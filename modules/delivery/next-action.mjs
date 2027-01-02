// `roborepo delivery next`: one command for every stage of delivering finished work. A run reads where
// the work stands, performs each step that needs no judgment, and ends on one next action for the
// agent. `nextAction` is the decision, a pure function of the facts of one read; `deliveryNext` is the
// run around it, which gathers those facts and performs the steps the decision asks for.
//
// It never pushes: the push guard reads pushes only as plain shell commands, so the push stays the
// agent's. Its Git writes are a new worktree, a merge of the base into the feature branch, a
// fast-forward to the remote branch, the record of the remote's default branch when a push needs it,
// and, with `--resolved`, staging the unmerged paths and the merge commit. It never resolves a conflict and never aborts a merge.
import fs from "node:fs";
import path from "node:path";
import { ForgeError } from "../forge/index.mjs";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { GIT_NETWORK_TIMEOUT_MS } from "../repositories/git-remote-operations.mjs";
import { resolveWorktreeFolder } from "../repositories/worktree-folder.mjs";
import { changeCiRecord, readCiRecord } from "./ci-record.mjs";
import { DEFAULT_TIMEOUT_MS, ciReport, failureLabel, formatCiLogs, formatCiSummary, systemClock } from "./ci-status.mjs";
import { GIVE_UP_HEADS, isWaitLive } from "./follow-up.mjs";
import {
  createDeliveryWorktree, currentPullRequest, fetchTrackingRefs, formatOtherWorktrees, formatWorktreeCreated, localDeliveryTarget,
  pullRequestsOf, recordDefaultBranch, remoteDefaultBranch, remoteRepository, updatePullRequest,
} from "./operations.mjs";
import { openPullRequest } from "./pr-open.mjs";
import { isProtectedBranch } from "./protected-branches.mjs";
import { PROVIDERS, requestReviews } from "./review-requests.mjs";

// The `--json` value lists. Programs read them, so a value is added when a new case needs one and
// never renamed or reused.
export const STAGES = Object.freeze(["primary", "not-pushed", "pushed"]);
export const ACTIONS = Object.freeze([
  "start-worktree", "enter-worktree", "edit-here", "commit", "push", "wait-again", "fix", "check-on-base", "resolve-conflict", "sync-head",
  "continue", "stop",
]);
export const CAUSES = Object.freeze({
  continue: Object.freeze(["base-failure", "no-checks"]),
  stop: Object.freeze(["closed", "cancelled", "fixes-spent", "retry-spent", "ci-timeout", "other-wait", "host-refused", "stacked"]),
  "start-worktree": Object.freeze(["name-in-use"]),
});

const THREE_HOURS_MS = 3 * 60 * 60_000;
// The fix commits a check gets before the run stops: one fewer than the heads it then failed on.
const MAX_FIXES = GIVE_UP_HEADS - 1;
// How many paths or commits a list prints before it says how many more there are.
const MAX_LISTED = 30;
// Long enough for the two reads, a poll apart, that a pass or a conflict needs.
const SHORTEST_WAIT_MS = 35_000;
const CONFLICT_MARKER = /^(<{7}|>{7}) /m;

// ---- the decision ----

// What the agent is told for each action. Every sentence lives here, so changing what an agent reads
// is a change to this table and its test, never to rule text. Each entry returns `{ next, commands }`:
// the sentence, and the commands it names. Names that come from the host (checks) are quoted and
// never complete a sentence on their own.
const again = (f, extra = "") => `roborepo delivery next${extra}${f.carry ?? ""}`;
const newWorktree = (f) => `roborepo delivery next --branch <name>${f.remoteGiven ? ` --remote ${f.remote}` : ""}`;
const quoted = (checks) => checks.map((check) => JSON.stringify(failureLabel(check).slice(0, 120))).join(", ");
const told = (next, ...commands) => ({ next, commands });
// Named wherever an agent is told to commit, so no harness falls back to its own `git add && git commit`.
const COMMIT = "roborepo delivery commit --message-file <file> -- <paths>";

const SENTENCES = {
  "start-worktree": (f) => told(
    `${{ protected: `This checkout is on the protected branch ${f.branch}. `, detached: "HEAD is detached here. " }[f.stageReason] ?? ""}`
    + `Work is not delivered from this checkout. Pick a branch name and run \`${newWorktree(f)}\`: it creates the branch in a new worktree.`,
    newWorktree(f)),
  "start-worktree/name-in-use": (f, { where }) => told(
    `Branch ${f.request?.name ?? f.branch} is already in use ${where}, so nothing was created. Run \`${newWorktree(f)}\` with another name.`,
    newWorktree(f)),
  "enter-worktree": (f) => told(
    `Move this session into ${f.request.path} before the first edit, then run \`${again(f)}\` there. Where the harness cannot move a session, work in that folder by its path if writes there are allowed; if not, tell the user the folder to open and end the turn. Edit nothing in this checkout.`,
    again(f)),
  "edit-here": (f) => told(
    `This worktree holds no other work: ${f.branch} has no commit ahead of ${f.remote}/${f.base} and no edits. Make the change here, commit it with \`${COMMIT}\`, then run \`${again(f)}\` again.`,
    COMMIT, again(f)),
  commit: (f, { first, held }) => told(
    `${held ? `The ${held} needs a tree with no uncommitted edits to tracked files, so nothing was changed. ` : ""}`
    + `Commit only your own paths with \`${COMMIT}\`, then run \`${again(f)}\` again.`
    + `${first ? ` If a listed path is not yours, this worktree holds other work: create a new one with \`${newWorktree(f)}\`.` : ""}`,
    COMMIT, again(f)),
  push: (f, { first }) => {
    const push = `git push -u ${shellWord(f.remote)} ${shellWord(f.branch)}`;
    const after = f.pullRequest ? again(f) : again(f, " --body-file <file>");
    return told(
      `Check the target and the outgoing commits above, then run \`${push}\` alone in its shell call. `
      + `${f.pullRequest ? `Then run \`${after}\` again.` : `Write a pull request body for a person in a file, then run \`${after}\`.`}`
      + `${first ? ` If a listed commit is not this task's, create a new worktree with \`${newWorktree(f)}\` instead.` : ""}`,
      push, after);
  },
  "wait-again": (f, { why }) => told(
    `${{ moved: "The branch moved again during this run.", restart: "The restarted run has not shown as started yet.", pending: "CI has no result yet.", unseen: `The host reports a conflict, but merging ${f.remote}/${f.base} here changed nothing, so its answer may be behind. If a second run says the same, report it and stop.` }[why]} `
    + `Run \`${again(f, f.retryRun ? ` --retry-run ${f.retryRun}` : "")}\` again, in the background where the harness wakes the session; do not end the turn with CI unread.`
    // A conflict no merge here can show is reported on its second run, so that wait has an end.
    + `${why === "unseen" ? "" : " Keep waiting with this command however many times it answers this way: no other command takes over the wait. Do not check CI with `gh` or `roborepo delivery ci` meanwhile."}`,
    again(f, f.retryRun ? ` --retry-run ${f.retryRun}` : "")),
  fix: (f, { checks }) => {
    // A run this run already tried to restart is not offered again: the host has answered for it.
    const retriable = checks.filter((check) => check.attempt === 1 && check.runId && !(f.restarted ?? []).includes(String(check.runId)));
    const retry = retriable.map((check) => again(f, ` --retry-run ${check.runId}`));
    return told(
      `Fix ${checks.length === 1 ? "this failure" : "these failures"}, commit, push, then run \`${again(f)}\` again. `
      + `This is ${checks.map((check) => `fix ${Math.min(check.failedHeads ?? 1, MAX_FIXES)} of ${MAX_FIXES} for ${quoted([check])}`).join(", ")}.`
      + `${retry.length ? ` If the log shows a runner or network error and no fault in the change, run \`${[...new Set(retry)].join("` or `")}\` instead.` : ""}`,
      again(f), ...new Set(retry));
  },
  "check-on-base": (f, { checks }) => {
    // A bare name with nothing for a shell to quote is printed where it names one failing check:
    // Codex approves only plain words, so the quoted `workflow / name` form needs the user there.
    const named = (check) => (/^[A-Za-z0-9_.-]+$/.test(check.check) && f.ci.failing.filter((other) => other.check === check.check).length === 1 ? check.check : failureLabel(check));
    const answers = checks.map((check) => again(f, ` --base-result ${shellWord(`${named(check)}=fails`)}`));
    return told(
      `Nothing says whether ${quoted(checks)} ${checks.length === 1 ? "fails" : "fail"} on the base commit${f.baseCommit ? ` ${f.baseCommit.slice(0, 12)}` : ""}. `
      + `Run ${checks.length === 1 ? "that check" : "each check"} locally on that commit, then run \`${answers.join("` and `")}\`, with \`=passes\` for a check that passes there.`,
      ...answers);
  },
  "resolve-conflict": (f) => told(
    `Resolve each unmerged path listed above in its file, then run \`${again(f, " --resolved")}\`: it stages those paths and concludes the merge. Report a conflict that needs a decision outside the change.`,
    again(f, " --resolved")),
  "sync-head": (f) => told(
    `The local and remote branches have diverged: ${count(f.outgoing.length, "local commit")} the remote lacks, and ${count(f.remoteAhead, "remote commit")} the local branch lacks. `
    + `Merge ${f.remote}/${f.branch} in, or ask the user, so they match; never rebase a pushed branch. Then run \`${again(f)}\` again.`,
    again(f)),
  continue: () => told("CI passed at the pushed commit. The report above has the pull request's link and commit, so do not look it up with `gh`. Finish what the task has left."),
  "continue/base-failure": () => told("Not green: CI fails only where the base branch fails too. Report that, then finish what the task has left."),
  "continue/no-checks": () => told("Not green: no CI check reported, so CI did not start. Report that, then finish what the task has left."),
  "stop/closed": () => told("Stop: the pull request is merged or closed. Report how it ended."),
  "stop/cancelled": (f, { checks }) => told(`Stop and report: ${quoted(checks)} was cancelled and nothing says it hit a time limit or never got a machine. Someone may have stopped it on purpose, so it is not restarted.`),
  "stop/fixes-spent": (f, { checks }) => told(
    `Stop and report: ${quoted(checks)} has failed on ${GIVE_UP_HEADS} commits in a row, so ${MAX_FIXES} fixes have not worked. Only when the user says to try again, run \`${again(f, " --reset-fixes")}\`.`,
    again(f, " --reset-fixes")),
  "stop/retry-spent": (f, { checks }) => told(`Stop and report: ${quoted(checks)} hit its time limit or never got a machine, and its run was already restarted, cannot be restarted, or the host does not say which attempt it is. A run is restarted once.`),
  "stop/ci-timeout": () => told("Stop and report: CI has been running for 3 hours at this commit and still has no result."),
  "stop/other-wait": (f) => told(`Stop: ${f.remote}/${f.branch} has a newer commit and another session is waiting for CI there. Report that, and leave the pull request to that session.`),
  "stop/host-refused": (f) => told(`Stop and report: the host refused to ${f.hostRefusal}. Its answer is printed above as data.`),
  "stop/stacked": (f) => {
    const { parents } = f;
    const stacked = again(f, " --stacked");
    const named = parents.map((parent) => `\`${parent.url}\` (\`${parent.branch}\`)`).join(" and ");
    const start = `This branch is built on open pull request${parents.length === 1 ? "" : "s"} ${named}, so pushing it would start a stack. Nothing was pushed. `;
    const end = ` If the user asked for stacked pull requests, or ${parents.length === 1 ? `\`${parents[0].branch}\`` : "one of those branches"} is a long-lived branch that work is meant to start from, run \`${stacked}\`.`;
    if (parents.length > 1) return told(`${start}Ask the user which of those pull requests the work belongs in.${end}`, stacked);
    const [parent] = parents;
    if (parent.primary) return told(`${start}\`${parent.branch}\` is checked out in the primary checkout, ${parent.checkout}, where no work is delivered, so ask the user how to add the work to that pull request.${end}`, stacked);
    // Git refuses a switch over edits to a file the two branches hold differently. The next run then
    // counts the new commit, so its steps include the merge.
    if (!parent.checkout && f.edits.tracked) return told(`${start}To add the work to that pull request instead, first commit your own paths here with \`${COMMIT}\`, then run \`${again(f)}\` again for the next steps.${end}`, COMMIT, again(f), stacked);
    // The parent's pull request has its own base, never itself.
    const inParent = f.base === parent.branch ? again({ ...f, carry: f.carry.replace(` --base ${shellWord(f.base)}`, "") }) : again(f);
    const steps = [];
    // Git still counts a branch as checked out in a worktree whose folder is gone.
    if (parent.missing) steps.push(`git worktree remove ${shellWord(parent.missing)}`);
    // Without a local branch the remote is named, because another remote can have the same branch.
    if (!parent.checkout) steps.push(parent.local ? `git switch ${shellWord(parent.branch)}` : `git switch -c ${shellWord(parent.branch)} --track ${shellWord(`${f.remote}/${parent.branch}`)}`);
    // `--ff-only` refuses when the parent's local branch has commits this one lacks.
    if (parent.hasOwnCommits) steps.push(`git merge ${parent.localAhead ? "" : "--ff-only "}${shellWord(f.branch)}`);
    // Without its upstream the parent counts as not pushed, and the next run would ask for another branch.
    if (parent.local && !parent.tracked) steps.push(`git branch ${shellWord(`--set-upstream-to=${f.remote}/${parent.branch}`)} ${shellWord(parent.branch)}`);
    const run = [...steps, inParent].map((command) => `\`${command}\``).join(", then ");
    const where = parent.checkout ? `in ${parent.checkout}, the checkout that has \`${parent.branch}\`` : parent.missing ? `here (the worktree that had \`${parent.branch}\` is gone from ${parent.missing}, but Git still lists it)` : "here";
    const how = parent.hasOwnCommits
      ? `Add the work to that pull request instead: ${where}, run ${run}.`
      : `This branch has no commit of its own, so work on \`${parent.branch}\` instead: ${where}, run ${run}.`;
    const edits = parent.checkout ? " Move uncommitted edits there with `roborepo delivery move-edits`." : "";
    return told(`${start}${how}${edits}${end}`, ...steps, inParent, stacked);
  },
};

const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
// One argument as a POSIX shell reads it, so a printed command can be copied as it is.
export const shellWord = (word) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${String(word).replaceAll("'", "'\\''")}'`);

const act = (facts, action, cause = null, detail = {}) => ({ action, cause, ...SENTENCES[cause ? `${action}/${cause}` : action](facts, detail) });
// A step the run performs itself before it reads again; never an agent's action.
const step = (name, detail = {}) => ({ run: name, ...detail });

// One read's facts to one action, or to a step for the run to perform. No I/O. The facts:
//   remote, branch, base     names for the commands a sentence prints; `carry` and `remoteGiven` add the options to repeat
//   stage                    one of STAGES; `stageReason` is "protected" or "detached" when that put it at "primary"
//   request                  `--branch`: { name, clash (where the name is in use, or null), path (the worktree, once known) }
//   merge                    a merge in progress: { unmerged: [paths], resolved (the flag) }
//   nameClash                not pushed, and the remote has a branch of this name
//   parents                  not pushed, and built on these open pull requests: { branch, url, checkout (the folder that has the
//                            branch, or null), primary (that folder is the primary checkout), missing (the folder of a worktree Git
//                            still lists for the branch, now gone, or null), local (it has a local branch), tracked (that branch's
//                            upstream is this one on the remote), hasOwnCommits (this branch has commits beyond it), localAhead (its
//                            local branch has commits this one lacks) }. Empty with `--stacked`
//   outgoing                 the commits the remote lacks, one line each; `remoteAhead` counts the reverse
//   edits                    { changed, staged, tracked }: paths with unstaged edits, staged paths, and whether a tracked file is edited
//   otherWait                another run's wait is live at the remote branch's head: the CI record names that commit and was
//                            read within the window a wait counts as live. This run's own earlier wait names a commit the
//                            local branch has, so it never counts
//   fastForwards, moves      how often this run fast-forwarded, and saw the branch move during a wait
//   pullRequest              the open pull request, once read
//   ci                       the CI report after a wait, with `pendingMs` since the wait at this head began, counted again after each CI result there
//   restarted, retryRun      the runs this run restarted, and the `--retry-run` still to act on
//   restartUnconfirmed       a restart the host has not shown as started
//   hostRefusal              what the host refused to do
//   baseCommit               the commit `failsOnBase` is judged against
//   mergeChangedNothing      this run merged the base in and the branch already held it
export function nextAction(facts) {
  const { request, merge, edits, ci } = facts;
  const hasEdits = edits.changed.length > 0 || edits.staged.length > 0;
  if (request) {
    if (request.path) return act(facts, "enter-worktree");
    if (request.clash) return act(facts, "start-worktree", "name-in-use", { where: request.clash });
    return step("create-worktree");
  }
  if (facts.stage === "primary") return act(facts, "start-worktree");
  if (merge) return merge.unmerged.length > 0 && !merge.resolved ? act(facts, "resolve-conflict") : step("conclude-merge");
  if (facts.hostRefusal) return act(facts, "stop", "host-refused");

  if (facts.stage === "not-pushed") {
    if (facts.nameClash) return act(facts, "start-worktree", "name-in-use", { where: `on ${facts.remote}` });
    if (facts.parents.length > 0) return act(facts, "stop", "stacked");
    if (facts.outgoing.length > 0) return act(facts, "push", null, { first: true });
    return hasEdits ? act(facts, "commit", null, { first: true }) : act(facts, "edit-here");
  }

  if (facts.remoteAhead > 0) {
    if (facts.otherWait) return act(facts, "stop", "other-wait");
    if (facts.outgoing.length > 0) return act(facts, "sync-head");
    if (facts.fastForwards > 0) return act(facts, "wait-again", null, { why: "moved" });
    return edits.tracked ? act(facts, "commit", null, { held: "fast-forward" }) : step("fast-forward");
  }
  // Before the wait, unpushed commits and uncommitted edits to tracked files come first. Once CI has answered, its
  // result stands whatever was edited meanwhile; only a base merge still needs a clean tree.
  if (!ci) {
    if (facts.outgoing.length > 0) return act(facts, "push");
    // A file Git does not track is not part of the pushed work, and may not be the agent's to commit.
    if (edits.tracked) return act(facts, "commit");
    if (facts.restartUnconfirmed) return act(facts, "wait-again", null, { why: "restart" });
    return facts.moves >= 2 ? act(facts, "wait-again", null, { why: "moved" }) : step("deliver");
  }

  if (ci.state === "closed") return act(facts, "stop", "closed");
  if (ci.state === "passed") return act(facts, "continue");
  if (ci.state === "base-failure" || ci.state === "no-checks") return act(facts, "continue", ci.state);
  if (ci.state === "pending") return ci.pendingMs >= THREE_HOURS_MS ? act(facts, "stop", "ci-timeout") : act(facts, "wait-again", null, { why: "pending" });
  if (ci.state === "moved") return step("reread");
  if (ci.state === "conflicting" && facts.mergeChangedNothing) return act(facts, "wait-again", null, { why: "unseen" });
  if (ci.state === "conflicting") return edits.tracked ? act(facts, "commit", null, { held: "base merge" }) : step("base-merge");
  return failedAction(facts);
}

// CI failed. Checks that fail on the base too are left out; of the rest, the first of these that
// applies: restart a run the host itself stopped on its first attempt (a time limit, or no machine
// free), stop, ask for the base result, fix.
function failedAction(facts) {
  const { ci, restarted = [] } = facts;
  const open = ci.failing.filter((check) => check.failsOnBase !== true);
  // Only an agent's own base result leaves a failed report with no failure of the branch's own.
  if (open.length === 0) return ci.running.length > 0 ? step("wait-all") : act(facts, "continue", "base-failure");
  const wasRestarted = (check) => restarted.includes(String(check.runId));
  const hostStopped = (check) => check.timedOut === true || check.noMachine === true;
  const restartable = open.find((check) => hostStopped(check) && check.attempt === 1 && check.runId && !wasRestarted(check));
  if (restartable) return step("restart", { runId: String(restartable.runId) });
  const stops = [
    ["cancelled", (check) => check.conclusion === "cancelled" && !hostStopped(check)],
    ["retry-spent", hostStopped],
    ["fixes-spent", (check) => (check.failedHeads ?? 0) >= GIVE_UP_HEADS],
  ];
  for (const [cause, applies] of stops) {
    const checks = open.filter(applies);
    if (checks.length > 0) return act(facts, "stop", cause, { checks });
  }
  const unknown = open.filter((check) => check.failsOnBase === null);
  return unknown.length > 0 ? act(facts, "check-on-base", null, { checks: unknown }) : act(facts, "fix", null, { checks: open });
}

// Printed when a wait begins, because the wait is then silent for up to 90 minutes: an agent that sees
// no output looks at CI another way, or ends its turn believing something will wake it.
const waitNotice = (url, head) => `Waiting for CI on ${url} at ${head.slice(0, 12)}. Nothing more is printed until CI has a result, which can take over an hour. `
  + "Do not look at the pull request or CI another way meanwhile. Unless this harness wakes the session when a background command ends, "
  + "stay in the turn and keep reading this command's output until its `next:` line.";

// ---- the run ----

// Runs until the work needs the agent, and returns the result `formatDeliveryNext` and
// `deliveryNextJson` print. Throws a refusal when it cannot name an action at all: no remote, a bad
// option, or an error from the commands it is built from. Options are the command's own (`remote`,
// `base`, `branch`, `title`, `body`, `timeoutMs`, `retryRun`, `baseResults`, `resetFixes`, `resolved`, `stacked`),
// `stateRoot`, `sweep` for a new worktree, and `carry`, the options every printed command repeats.
// `onWait` is given one line of text when the run first waits for CI at a commit.
// Tests pass `providers`, `reviewers`, `clock`, `fetch`, `defaultBranch`, and short `waits`.
export async function deliveryNext(cwd, options = {}) {
  const {
    stateRoot, providers, reviewers = PROVIDERS, clock = systemClock, fetch = fetchTrackingRefs, defaultBranch = remoteDefaultBranch,
    timeoutMs = DEFAULT_TIMEOUT_MS, waits = {}, logsUnread = null, onWait = () => {},
  } = options;
  const remoteOption = options.remote ?? "origin";
  const configured = (await gitLines(cwd, ["remote"]));
  if (configured.length === 0) throw new Error("This repository has no remote, so there is no pull request to deliver through. Keep the work local, or add a remote first");
  // A URL passed as the remote can carry a token, so only a plain name is printed back.
  if (!configured.includes(remoteOption)) throw new Error(`Unknown configured remote: ${/^[A-Za-z0-9._-]+$/.test(remoteOption) ? remoteOption : "a non-name value (not printed)"}`);

  const checkout = await readCheckout(cwd, remoteOption);
  const deadline = clock.now() + timeoutMs;
  const run = {
    notes: [], reviewers: [], report: null, lastCiState: null, pullRequest: null, worktree: null, fastForwards: 0, moves: 0, restarted: [],
    restartUnconfirmed: false, hostRefusal: null, retryRun: options.retryRun ?? null, resetFixes: Boolean(options.resetFixes),
    baseResults: options.baseResults ?? [], baseCommit: null, fetched: false, request: null, announcedHead: null,
  };
  const context = { cwd, options, stateRoot, providers, reviewers, clock, fetch, defaultBranch, waits, logsUnread, onWait, deadline, checkout, run };

  if (options.branch) run.request = await readWorktreeRequest(context, options.branch);
  if (options.resolved && !checkout.merging) throw new Error("No merge is in progress here, so there is nothing for --resolved to conclude");

  while (true) {
    const facts = await readFacts(context);
    const decision = nextAction(facts);
    if (decision.action === "push" && !(await recordDefaultBranch(cwd, facts.remote, defaultBranch))) {
      run.notes.push(`The default branch of ${facts.remote} is not recorded here and could not be read, so the push may wait for the user's approval.`);
    }
    if (!decision.run) return result(context, { ...facts, head: await gitLine(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]) }, decision);
    await STEPS[decision.run](context, facts, decision);
  }
}

// Each step the decision can ask the run to perform. A step changes the world or the run's own notes,
// and the next read picks up what it did.
const STEPS = {
  async "create-worktree"({ cwd, options, stateRoot, run }) {
    const { remote = "origin", sweep = null, branch } = options;
    const report = await createDeliveryWorktree(cwd, branch, { remote, stateRoot, sweep });
    // Another session can take the name between the check and the call.
    if (!report.ok && /already exists (locally|on )/.test(report.reason)) {
      run.request = { name: branch, clash: /already exists locally/.test(report.reason) ? "locally" : `on ${remote}`, path: null };
      return;
    }
    if (!report.ok) throw new Error(report.reason);
    if (report.otherWorktrees) run.notes.push(formatOtherWorktrees(report.otherWorktrees));
    run.notes.push(formatWorktreeCreated(report));
    run.worktree = { path: report.path, name: report.name, branch: report.branch };
    run.request = { name: branch, clash: null, path: report.path };
  },

  // Concludes a merge found in progress. With `--resolved` it first stages exactly the unmerged
  // paths, on the agent's word that each is resolved, and refuses one that still holds a marker.
  async "conclude-merge"(context, facts) {
    const { checkout, run } = context;
    const { unmerged } = facts.merge;
    await requireFeatureBranch(context, facts);
    const marked = unmerged.filter((file) => CONFLICT_MARKER.test(readOrEmpty(path.join(checkout.top, file))));
    if (marked.length > 0) throw new Error(`Conflict markers remain in ${marked.join(", ")}. Finish resolving ${marked.length === 1 ? "it" : "them"}, then run the command with --resolved again`);
    // Git lists unmerged paths from the top of the checkout, so they are staged from there, wherever the command was run.
    if (unmerged.length > 0) await gitWrite(checkout.top, ["--literal-pathspecs", "add", "--", ...unmerged], "Staging the resolved paths failed");
    await gitWrite(checkout.top, ["commit", "--quiet", "--no-edit"], "The merge commit failed");
    checkout.merging = false;
    run.notes.push(`Concluded the merge${unmerged.length > 0 ? ` after staging ${count(unmerged.length, "resolved path")}` : ""}.`);
  },

  async "fast-forward"(context, facts) {
    const { cwd, run } = context;
    await requireFeatureBranch(context, facts);
    await gitWrite(cwd, ["merge", "--ff-only", "--quiet", `refs/remotes/${facts.remote}/${facts.branch}`], `The fast-forward to ${facts.remote}/${facts.branch} failed`);
    run.fastForwards += 1;
    run.report = null;
    run.notes.push(`Fast-forwarded ${facts.branch} to ${facts.remote}/${facts.branch} at ${(await gitLine(cwd, ["rev-parse", "--short", "HEAD"])) ?? "its head"}.`);
  },

  // Merges the base in. A conflict leaves the merge in progress for the next read to report; any
  // other failure, such as an untracked file in the way, is a refusal with Git's message.
  async "base-merge"(context, facts) {
    const { cwd, checkout, fetch, run } = context;
    await fetch(cwd, facts.remote);
    await requireFeatureBranch(context, facts);
    const before = await gitLine(cwd, ["rev-parse", "HEAD"]);
    const merged = await runGitProcess(cwd, ["merge", "--no-edit", `refs/remotes/${facts.remote}/${facts.base}`], { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
    // The branch already holds the base, so there is nothing to push and no reason to wait again:
    // the report stands, and the decision ends the run.
    if (merged.ok && await gitLine(cwd, ["rev-parse", "HEAD"]) === before) {
      run.mergeChangedNothing = true;
      return;
    }
    run.report = null;
    if (merged.ok) {
      run.notes.push(`Merged ${facts.remote}/${facts.base} into ${facts.branch} with no conflict.`);
      return;
    }
    checkout.merging = await isMerging(cwd);
    if (!checkout.merging || (await unmergedPaths(cwd)).length === 0) {
      throw new Error(`The merge of ${facts.remote}/${facts.base} into ${facts.branch} failed: ${(merged.stderr || merged.error || "").trim()}`);
    }
    run.notes.push(`Started the merge of ${facts.remote}/${facts.base} into ${facts.branch}; it stopped on conflicts and is left in progress.`);
  },

  // The branch moved during a wait: drop the result and read where the two branches stand now.
  async reread({ run }) {
    run.moves += 1;
    run.report = null;
    run.fetched = false;
  },

  // Every check has to finish before a failure the base has too can be judged by the others.
  async "wait-all"(context) {
    await waitForCi(context, { all: true });
  },

  // Restarts a run's failed checks once every check of it has finished. A host that refuses the
  // restart ends the run on `stop`; any other failure is a refusal.
  async restart(context, facts, { runId }) {
    const { cwd, providers, waits, run } = context;
    if (facts.ci.running.length > 0) {
      await waitForCi(context, { all: true });
      if (run.report.state !== "failed" || !run.report.failing.some((check) => String(check.runId) === runId)) return;
    }
    run.restarted.push(runId);
    run.retryRun = null;
    let message;
    try {
      message = await updatePullRequest(cwd, "retry-ci", runId, { providers, ...waits });
    } catch (error) {
      // Someone stopped the whole run, not only the job that found no machine: nothing restarts it,
      // and the run counts as restarted, so the next action is `stop`.
      if (RUN_WAS_CANCELLED.test(error.message)) {
        run.notes.push(`Run ${runId} was cancelled as a whole, so no new attempt was started.`);
        return;
      }
      if (!isHostRefusal(error)) throw error;
      refusedByHost(run, `restart run ${runId}`, error);
      return;
    }
    run.notes.push(`Restarted the failed checks of run ${runId}.`);
    run.report = null;
    run.restartUnconfirmed = !/ completed for /.test(message);
  },

  // The pull request step, then the wait for CI at the pushed commit.
  async deliver(context, facts) {
    const { cwd, options, stateRoot, providers, reviewers, fetch, waits, run } = context;
    const target = await localDeliveryTarget(cwd, { providers });
    const host = pullRequestsOf(target, { providers });
    const open = await host.findPullRequests(cwd, target.repo, target.branch);
    if (!Array.isArray(open)) throw new Error("The host's list of open pull requests could not be read");
    if (open.length === 0) {
      // A branch whose pull request already merged at this commit must not get a second one, so a
      // host that cannot say refuses the run: nothing is opened on an unknown answer.
      const merged = await host.findMergedPullRequests(cwd, target.repo, target.branch);
      if (merged.some((pr) => pr.headRefOid === target.head)) {
        const landed = merged.find((pr) => pr.headRefOid === target.head);
        run.report = { state: "closed", head: target.head, pullRequest: { number: landed.number, url: landed.url }, failing: [], running: [], passed: [], skipped: [] };
        return;
      }
      let opened;
      try {
        opened = await openPullRequest(cwd, { title: options.title ?? null, body: options.body ?? null, base: options.base ?? null, expect: { branch: target.branch, head: target.head }, providers, fetch });
      } catch (error) {
        if (!isHostRefusal(error)) throw error;
        refusedByHost(run, "open the pull request", error);
        return;
      }
      if (!opened.ok) throw new Error(opened.reason);
      run.notes.push(`Opened draft pull request ${opened.url} from ${opened.branch} into ${opened.base}.`);
      // A review that could not be asked for never fails delivery.
      run.reviewers = await requestReviews(cwd, { providers: reviewers, hostProviders: providers, ...waits })
        .catch((error) => [`Review request not made: ${cleanLine(error.message)}`]);
    }
    const { pr } = await currentPullRequest(cwd, { providers, checkHead: false });
    run.pullRequest = { number: pr.number, url: pr.url };
    if (open.length > 0 && typeof options.body === "string" && sameText(options.body, pr.body) === false) {
      await updatePullRequest(cwd, "pr-body", options.body, { providers, checkHead: false });
      run.notes.push("Updated the pull request body.");
    }
    if (run.resetFixes) {
      changeCiRecord(stateRoot, target.repo, pr.number, (record) => ({ ...record, checks: {} }));
      run.resetFixes = false;
      run.notes.push("Cleared the count of failed fixes for this pull request.");
    }
    await waitForCi(context, { all: Boolean(run.retryRun), pr, target });
    if (run.retryRun) await actOnRetryRequest(context, facts);
  },
};

// Waits for CI within what is left of the run's time, and of the 3 hours one commit gets, then keeps
// the report with the facts only the record and the base hold.
async function waitForCi(context, { all = false, pr = null, target = null } = {}) {
  const { cwd, stateRoot, providers, reviewers, clock, logsUnread, onWait, deadline, run } = context;
  target ??= await localDeliveryTarget(cwd, { providers });
  const number = pr?.number ?? run.pullRequest?.number;
  if (run.announcedHead !== target.head) {
    run.announcedHead = target.head;
    onWait(waitNotice(pr?.url ?? run.pullRequest?.url, target.head));
  }
  const before = number ? readCiRecord(stateRoot, target.repo, number) : null;
  const startedAt = before?.head === target.head && before.state === "pending" && before.waitStartedAt ? Date.parse(before.waitStartedAt) : clock.now();
  const left = Math.min(deadline, startedAt + THREE_HOURS_MS) - clock.now();
  const report = await ciReport(cwd, { wait: true, all, timeoutMs: Math.max(context.waits.shortestWaitMs ?? SHORTEST_WAIT_MS, left), stateRoot, providers, reviewers, clock, logsUnread });
  const record = readCiRecord(stateRoot, target.repo, report.pullRequest.number);
  if (!record && report.state === "pending") run.notes.push("The wait could not be recorded in RoboRepo's state folder, so the 3-hour limit at one commit is not counted across runs.");
  const base = await gitLine(cwd, ["merge-base", target.head, `refs/remotes/${target.remote}/${pr?.baseRefName ?? run.prBase}`]);
  run.prBase = pr?.baseRefName ?? run.prBase;
  run.baseCommit = base;
  run.pullRequest = report.pullRequest;
  run.lastCiState = report.state;
  const answered = keepBaseResults(context, { report, record, target, base });
  run.report = {
    ...report,
    failing: report.failing.map((check) => (check.failsOnBase === null && answered[failureLabel(check)]?.base === base ? { ...check, failsOnBase: answered[failureLabel(check)].fails } : check)),
    pendingMs: record?.head === report.head && record.waitStartedAt ? clock.now() - Date.parse(record.waitStartedAt) : 0,
  };
}

// Stores the `--base-result` answers this run was given, each with the base commit it was given
// for, and returns every answer the record holds. An answer that names no failing check is refused.
function keepBaseResults({ stateRoot, run }, { report, record, target, base }) {
  const stored = { ...record?.baseResults };
  if (run.baseResults.length > 0 && report.failing.length === 0) {
    run.notes.push("No check is failing, so the --base-result answer was not kept. Give it again if a later run asks for it.");
    run.baseResults = [];
  }
  if (run.baseResults.length === 0) return stored;
  if (!base) throw new Error("The commit this branch last shares with its base could not be found, so a --base-result cannot be kept");
  for (const { check, fails } of run.baseResults) {
    const named = report.failing.filter((failure) => failure.check === check || failureLabel(failure) === check);
    if (named.length === 0) throw new Error(`No failing check is named ${JSON.stringify(check)}. The failing checks are: ${report.failing.map((failure) => JSON.stringify(failureLabel(failure))).join(", ")}`);
    for (const failure of named) stored[failureLabel(failure)] = { fails, base };
  }
  run.baseResults = [];
  changeCiRecord(stateRoot, target.repo, report.pullRequest.number, (current) => ({ ...current, baseResults: stored }));
  return stored;
}

// `--retry-run`: the restart only the agent can call for. Refuses a run that is not failing here, and
// one whose attempt is above 1 or unknown, so a run is restarted once however often it is asked for.
async function actOnRetryRequest(context, facts) {
  const { run } = context;
  const { report } = run;
  if (report.state === "pending") return;
  const runId = String(run.retryRun);
  // Any other result leaves nothing to restart: the next action comes from the state itself.
  if (!["failed", "base-failure"].includes(report.state)) {
    run.retryRun = null;
    return;
  }
  const failure = report.failing.find((check) => String(check.runId) === runId);
  if (!failure) throw new Error(`Run ${runId} is not a failed run of ${report.pullRequest.url} at ${report.head}, so it is not restarted`);
  if (failure.attempt !== 1) throw new Error(`Run ${runId} is on attempt ${failure.attempt ?? "unknown"}; a run is restarted once, on its first attempt`);
  await STEPS.restart(context, { ...facts, ci: report }, { runId });
}

// `retry-ci`'s refusal of a run that ended cancelled with no job at its time limit.
const RUN_WAS_CANCELLED = /run conclusion is cancelled, expected failure or a time limit/;

const isHostRefusal = (error) => error instanceof ForgeError && error.kind !== "unavailable";

function refusedByHost(run, what, error) {
  run.hostRefusal = what;
  run.notes.push(`The host's answer, as data: ${cleanLine(error.message)}`);
}

// A wait can last 90 minutes, and the session may have switched this checkout to another branch
// meanwhile. Every read and every Git write is for the branch the run began on, so the run refuses
// before it could fast-forward or merge into whatever is checked out now.
async function requireSameBranch({ cwd, checkout }) {
  const now = await gitLine(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (now !== checkout.branch) {
    throw new Error(`This checkout was on ${checkout.branch} when the run began and is now ${now ? `on ${now}` : "detached"}, so nothing more was changed. Run the command again from the branch to deliver`);
  }
}

// A clone can lack the local ref that names the remote's default branch, so before a Git write the
// remote itself is asked: the default branch is never merged into or fast-forwarded here.
async function requireFeatureBranch(context, facts) {
  await requireSameBranch(context);
  const { cwd, checkout, defaultBranch } = context;
  if (await defaultBranch(cwd, facts.remote) === checkout.branch) {
    throw new Error(`${checkout.branch} is the default branch of ${facts.remote}, so nothing was changed. Deliver from a feature branch`);
  }
}

// ---- the facts ----

// What does not change during a run except by the run's own steps: where it was started.
async function readCheckout(cwd, remoteOption) {
  const top = await gitLine(cwd, ["rev-parse", "--show-toplevel"]);
  const gitDir = await gitLine(cwd, ["rev-parse", "--absolute-git-dir"]);
  const commonDir = await gitLine(cwd, ["rev-parse", "--git-common-dir"]);
  if (!top || !gitDir || !commonDir) throw new Error("This directory is not inside a Git checkout");
  const branch = await gitLine(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  // Git prints one of these resolved and the other as given, so a checkout under a symlinked folder
  // is compared by where each really is.
  const primary = fs.realpathSync(path.resolve(cwd, commonDir)) === fs.realpathSync(gitDir);
  const pushedTo = branch ? await pushedRemote(cwd, branch) : null;
  const remote = pushedTo ?? remoteOption;
  const reason = !branch ? "detached" : await isProtectedBranch(cwd, branch, remote) ? "protected" : null;
  return {
    top: fs.realpathSync(top), gitDir, branch, remote, merging: await isMerging(cwd),
    stage: primary || reason ? "primary" : pushedTo ? "pushed" : "not-pushed", stageReason: reason,
  };
}

// The remote a branch was pushed to, or null. Pushed means `git push -u` has set the upstream to the
// branch's own name on one remote.
async function pushedRemote(cwd, branch) {
  const remotes = await gitLines(cwd, ["config", "--get-all", `branch.${branch}.remote`]);
  const merges = await gitLines(cwd, ["config", "--get-all", `branch.${branch}.merge`]);
  return remotes.length === 1 && merges.join("\n") === `refs/heads/${branch}` ? remotes[0] : null;
}

// `--branch`: where the name stands. A second run with the same name finds the worktree the first
// one made: the branch with no upstream, no commit ahead of the remote default branch and no edits,
// checked out in the repo's worktree folder.
async function readWorktreeRequest({ cwd, options, stateRoot, fetch, defaultBranch, run }, name) {
  const remote = options.remote ?? "origin";
  const free = { name, clash: null, path: null };
  // A name Git refuses or expands is left to the worktree step, which says why.
  if ((await gitLine(cwd, ["check-ref-format", "--branch", name])) !== name) return free;
  if (await gitLine(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) {
    const folder = resolveWorktreeFolder(cwd, { stateRoot })?.folder;
    const expected = folder ? path.join(folder, name) : null;
    const listed = (await gitLine(cwd, ["worktree", "list", "--porcelain"]) ?? "").split("\n\n")
      .find((entry) => entry.split("\n").includes(`branch refs/heads/${name}`));
    const at = listed ? /^worktree (.+)$/m.exec(listed)?.[1] : null;
    const inFolder = at && expected && fs.existsSync(at) && fs.existsSync(expected) && fs.realpathSync(at) === fs.realpathSync(expected);
    if (inFolder && (await gitLines(cwd, ["config", "--get-all", `branch.${name}.remote`])).length === 0) {
      await fetch(cwd, remote);
      const ahead = await gitLine(cwd, ["rev-list", "--count", `refs/remotes/${remote}/${await defaultBranch(cwd, remote)}..refs/heads/${name}`]);
      if (ahead === "0" && (await readEdits(at)).none) {
        const adminDir = await gitLine(at, ["rev-parse", "--absolute-git-dir"]);
        run.worktree = { path: fs.realpathSync(at), name: adminDir ? path.basename(adminDir) : name, branch: name };
        run.notes.push(`Worktree ${run.worktree.path}, made by an earlier run\nWorktree name: ${run.worktree.name}\nBranch: ${name}, no upstream`);
        return { ...free, path: run.worktree.path };
      }
    }
    return { ...free, clash: "locally" };
  }
  await fetch(cwd, remote);
  if (await gitLine(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${name}`])) return { ...free, clash: `on ${remote}` };
  return free;
}

async function readFacts(context) {
  const { cwd, options, stateRoot, providers, clock, fetch, defaultBranch, checkout, run } = context;
  const { branch, remote, stage } = checkout;
  const facts = {
    remote, branch, base: run.prBase ?? options.base ?? null, carry: options.carry ?? "", remoteGiven: Boolean(options.remote),
    stage, stageReason: checkout.stageReason, request: run.request, merge: null, nameClash: false, parents: [], outgoing: [], remoteAhead: 0,
    edits: { changed: [], staged: [], untracked: [], tracked: false }, otherWait: false, fastForwards: run.fastForwards, moves: run.moves,
    pullRequest: run.pullRequest, ci: run.report, restarted: run.restarted, retryRun: run.retryRun, restartUnconfirmed: run.restartUnconfirmed,
    hostRefusal: run.hostRefusal, baseCommit: run.baseCommit, mergeChangedNothing: Boolean(run.mergeChangedNothing), repository: null,
  };
  if (facts.request || stage === "primary") return facts;
  await requireSameBranch(context);
  if (checkout.merging) {
    facts.merge = { unmerged: await unmergedPaths(cwd), resolved: Boolean(options.resolved) };
    return facts;
  }
  if (!run.fetched) {
    await fetch(cwd, remote);
    run.fetched = true;
  }
  facts.edits = await readEdits(cwd);
  const hosted = await remoteRepository(cwd, remote, { providers });
  facts.repository = hosted?.repo ?? null;
  const remoteBranch = `refs/remotes/${remote}/${branch}`;
  const remoteHead = await gitLine(cwd, ["rev-parse", "--verify", "--quiet", `${remoteBranch}^{commit}`]);

  if (stage === "not-pushed" || !remoteHead) {
    facts.base ??= await defaultBranch(cwd, remote);
    const baseRef = `refs/remotes/${remote}/${facts.base}`;
    if (!(await gitLine(cwd, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]))) throw new Error(`${remote} has no base branch ${facts.base}`);
    facts.nameClash = stage === "not-pushed" && Boolean(remoteHead);
    facts.outgoing = await commitLines(cwd, `${baseRef}..HEAD`);
    if (stage === "not-pushed" && !facts.nameClash && !options.stacked && hosted) facts.parents = await readParents(context, hosted, options.base ? null : facts.base);
    return facts;
  }
  facts.outgoing = await commitLines(cwd, `${remoteBranch}..HEAD`);
  facts.remoteAhead = Number(await gitLine(cwd, ["rev-list", "--count", `HEAD..${remoteBranch}`])) || 0;
  if (facts.remoteAhead === 0 && facts.outgoing.length === 0) return facts;
  // Only a branch that differs from its remote needs the host before the pull request step: to tell
  // whether another run waits there, and whether the push that follows still needs a body.
  const known = await openPullRequestOf({ cwd, providers });
  facts.pullRequest ??= known && { number: known.number, url: known.url };
  facts.otherWait = facts.remoteAhead > 0 && Boolean(known)
    && readCiRecord(stateRoot, known.repo, known.number)?.head === remoteHead && isWaitLive(stateRoot, known.repo, known.number, clock.now());
  if (facts.outgoing.length > 0) facts.base ??= known?.base ?? await defaultBranch(cwd, remote).catch(() => null);
  return facts;
}

// The open pull requests an unpushed branch is built on: those whose branch tip HEAD contains and the
// default branch lacks. Of a chain only the nearest is returned. Protected branches are left out,
// because agents never commit there. The tracking refs are those the run just fetched, and the host
// says which still have an open pull request: a branch merged by squash keeps its ref. A question
// nothing answers adds a note and holds nothing up, since a stack costs inconvenience, not work.
// `main` is the default branch when the caller has already read it.
async function readParents({ cwd, providers, defaultBranch, checkout, run }, hosted, main) {
  const { remote } = checkout;
  const prefix = `refs/remotes/${remote}/`;
  const unread = (what, error) => run.notes.push(`Not checked: whether ${what}. The answer, as data: ${cleanLine(error.message)}`);
  try { main ??= await defaultBranch(cwd, remote); } catch (error) { unread("this branch is built on another open pull request", error); return []; }
  const contained = [];
  for (const line of await gitLines(cwd, ["for-each-ref", "--merged=HEAD", `--no-merged=${prefix}${main}`, "--format=%(objectname) %(refname)", `refs/remotes/${remote}`])) {
    const [tip, ref] = line.split(" ");
    const branch = ref.slice(prefix.length);
    if (branch !== "HEAD" && !(await isProtectedBranch(cwd, branch, remote))) contained.push({ branch, tip });
  }
  const host = pullRequestsOf(hosted, { providers });
  const open = [];
  for (const match of contained) {
    try {
      const listed = await host.findPullRequests(cwd, hosted.repo, match.branch);
      if (!Array.isArray(listed)) throw new Error("The host's list of open pull requests could not be read");
      const own = listed.find((pr) => pr.isCrossRepository === false);
      if (own) open.push({ ...match, url: own.url });
    } catch (error) {
      unread(`${match.branch}, which this branch is built on, has an open pull request`, error);
    }
  }
  if (open.length === 0) return [];
  const nearest = await gitLines(cwd, ["merge-base", "--independent", ...open.map(({ tip }) => tip)]);
  const worktrees = (await gitLine(cwd, ["worktree", "list", "--porcelain"]) ?? "").split("\n\n").map((entry) => entry.split("\n"));
  const parents = [];
  for (const { branch, tip, url } of open.filter((match) => nearest.includes(match.tip))) {
    const holder = worktrees.find((lines) => lines.includes(`branch refs/heads/${branch}`));
    const folder = holder?.[0].slice("worktree ".length);
    parents.push({
      branch, url, checkout: folder && fs.existsSync(folder) ? folder : null,
      // Git lists the primary checkout first.
      primary: Boolean(holder) && holder === worktrees[0],
      missing: folder && !fs.existsSync(folder) ? folder : null,
      local: Boolean(await gitLine(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])),
      tracked: (await pushedRemote(cwd, branch)) === remote,
      hasOwnCommits: Number(await gitLine(cwd, ["rev-list", "--count", `${tip}..HEAD`])) > 0,
      localAhead: Number(await gitLine(cwd, ["rev-list", "--count", `HEAD..refs/heads/${branch}`])) > 0,
    });
  }
  return parents;
}

// The branch's one open pull request as `{ repo, number, url, base }`, or null when there is none or
// the host cannot say: a read made only to word a sentence must not refuse the run.
async function openPullRequestOf({ cwd, providers }) {
  try {
    const target = await localDeliveryTarget(cwd, { providers });
    const open = await pullRequestsOf(target, { providers }).findPullRequests(cwd, target.repo, target.branch);
    if (!Array.isArray(open) || open.length !== 1) return null;
    return { repo: target.repo, number: open[0].number, url: open[0].url, base: open[0].baseRefName };
  } catch {
    return null;
  }
}

// The checkout's uncommitted work: paths with unstaged edits (untracked files included), staged
// paths, untracked files alone, and whether any tracked file is edited, which is what a merge or
// fast-forward must not meet and what holds a pushed branch back from its CI wait.
async function readEdits(cwd) {
  const status = await runGitProcess(cwd, ["status", "--porcelain", "-z"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  if (!status.ok) throw new Error(status.stderr || status.error || "git status failed");
  const changed = [];
  const staged = [];
  const untracked = [];
  let tracked = false;
  const fields = status.stdout.split("\0").filter(Boolean);
  for (let index = 0; index < fields.length; index += 1) {
    const [x, y] = fields[index];
    const file = fields[index].slice(3);
    // A rename or copy is followed by the path it came from.
    if (x === "R" || x === "C") index += 1;
    if (x === "?") untracked.push(file);
    else tracked = true;
    if (x !== " " && x !== "?") staged.push(file);
    if (y !== " ") changed.push(file);
  }
  return { changed, staged, untracked, tracked, none: fields.length === 0 };
}

// ---- the result ----

function result({ cwd, checkout, run }, facts, decision) {
  const lists = [];
  const list = (title, items) => {
    if (items.length === 0) return;
    lists.push(`${title} (${items.length}):`, ...items.slice(0, MAX_LISTED).map((item) => `  ${cleanLine(item)}`));
    if (items.length > MAX_LISTED) lists.push(`  and ${items.length - MAX_LISTED} more`);
  };
  // Git lists paths from the top of the checkout; `roborepo delivery commit` reads them from the
  // folder it runs in, so they are printed from the folder this command ran in.
  const here = fs.realpathSync(cwd);
  const paths = (files) => files.map((file) => path.relative(here, path.join(checkout.top, file)) || ".");
  const listPaths = (title, files) => list(title, paths(files));
  if (decision.action === "push") {
    lists.push(`Target: ${facts.repository ? `${facts.repository}, remote ${facts.remote}` : `remote ${facts.remote}`}, base ${facts.base ?? "the pull request's base"}`);
    list("Outgoing commits", facts.outgoing);
  }
  if (decision.action === "commit") {
    listPaths("Changed paths", facts.edits.changed);
    listPaths("Already staged", facts.edits.staged);
  }
  else if (checkout.stage === "pushed") listPaths("Untracked paths, left out of the pushed work", facts.edits.untracked ?? []);
  if (decision.action === "resolve-conflict") listPaths("Unmerged paths", facts.merge.unmerged);
  if (decision.action === "sync-head") list("Local commits the remote lacks", facts.outgoing);
  const report = run.report;
  const baseJudged = decision.action === "continue" && decision.cause === "base-failure";
  return {
    ok: true, stage: checkout.stage, ciState: baseJudged ? "base-failure" : report?.state ?? run.lastCiState, action: decision.action, cause: decision.cause,
    next: decision.next, commands: decision.commands, head: facts.head, pullRequest: report?.pullRequest ?? run.pullRequest ?? facts.pullRequest ?? null,
    reviewers: run.reviewers, worktree: run.worktree,
    // `logError` is why a check's log excerpt is missing, so a reader of --json knows the failure's output was not seen.
    failing: (report?.failing ?? []).map(({ check, workflow, runId, attempt, failsOnBase, failedHeads, logError }) => ({ check, workflow, runId, attempt, failsOnBase, failedHeads, logError: logError ?? null })),
    // The summary line names the state the run judged, as `ciState` does.
    text: { report: report && baseJudged ? { ...report, state: "base-failure" } : report, notes: run.notes, lists },
  };
}

// The names a program may rely on; `text` is what `formatDeliveryNext` prints from.
export function deliveryNextJson({ text, ...json }) {
  return json;
}

// The CI report as `delivery ci` prints it, the reviewer lines, each failing check's log excerpt,
// what the run did and what the agent has to judge, then the one `next:` line, always last.
export function formatDeliveryNext(outcome) {
  const { report, notes, lists } = outcome.text;
  const lines = [];
  if (report) lines.push(formatCiSummary(report, { pendingHint: false }));
  lines.push(...outcome.reviewers);
  if (report) lines.push(...formatCiLogs(report));
  if (lines.length > 0 && notes.length + lists.length > 0) lines.push("");
  lines.push(...notes, ...lists, "", `next: ${outcome.action} — ${outcome.next}`);
  return lines.join("\n").replace(/^\n+/, "");
}

// 0 once CI passed at the pushed commit, 2 to run the command again, and 1 for every other action.
export const deliveryNextExitCode = (outcome) => (outcome.action === "continue" && outcome.cause === null ? 0 : outcome.action === "wait-again" ? 2 : 1);

// ---- Git ----

async function gitLine(cwd, args) {
  const found = await runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  return found.ok ? found.stdout.trim() : null;
}

const gitLines = async (cwd, args) => ((await gitLine(cwd, args)) ?? "").split("\n").filter(Boolean);

// A Git write the run chose; a failure is a refusal that carries Git's message.
async function gitWrite(cwd, args, failure) {
  const done = await runGitProcess(cwd, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS, keepAgentGitConfig: true });
  if (!done.ok) throw new Error(`${failure}: ${(done.stderr || done.error || `exit ${done.code}`).trim()}`);
}

const isMerging = async (cwd) => Boolean(await gitLine(cwd, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]));

async function unmergedPaths(cwd) {
  const listed = await runGitProcess(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
  return listed.ok ? listed.stdout.split("\0").filter(Boolean) : [];
}

// A range's commits, newest first, as `<short id> <subject>`. A merged-in branch's own commits stay
// out, so a base merge is one line.
const commitLines = (cwd, range) => gitLines(cwd, ["log", "--first-parent", "--format=%h %s", range]);

function readOrEmpty(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

// Text from the host or from commit subjects, kept to one line without control characters.
const cleanLine = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").slice(0, 500);

// Whether two bodies say the same once line endings and outer blank space are set aside. Null when
// the host gave no body to compare with.
function sameText(wanted, current) {
  if (typeof current !== "string") return null;
  const plain = (text) => text.replace(/\r\n/g, "\n").trim();
  return plain(wanted) === plain(current);
}
