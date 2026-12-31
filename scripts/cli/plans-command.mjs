// `roborepo plans`: the deterministic plan-suite operations the suite skills run instead of
// composing Git commands. The portal's snapshot API lives in plans.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRepositoryPlanSnapshot, domainError, selectRepositoryPlan, validateRepositoryPlans } from "../../modules/plan-suite/index.mjs";
import { placePlan } from "../../modules/plan-suite/backlog-registry.mjs";
import { approvePlan, savePlan, setConfigNamespaces } from "../../modules/plan-suite/plan-writes.mjs";
import { initStore, locateStore, refreshStore, requireStore } from "../../modules/plan-suite/plan-store.mjs";
import { LIFECYCLE_MODEL } from "../../modules/plan-suite/lifecycle-manifest.mjs";
import { linkedWorktreeNamed, primaryCheckout } from "../../modules/plan-suite/plan-git.mjs";
import { approvalFreshness, completionPreflight, mergeReadiness } from "../../modules/plan-suite/review-gates.mjs";
import { planLanding } from "../../modules/plan-suite/landing-gate.mjs";
import { REPORT_COMMANDS, REPORT_NEXT, REPORT_OUTCOMES, reportLines } from "../../modules/plan-suite/report-lines.mjs";
import { syncBase } from "../../modules/plan-suite/sync-base.mjs";
import { transitionPlan } from "../../modules/plan-suite/transition.mjs";
import { stopPlanServers } from "../../modules/plan-suite/stop-servers.mjs";
import { findPlansMissingFrontmatter, repairPlansMissingFrontmatter } from "../../modules/plan-suite/repair.mjs";
import { plansSessionTitleCommand } from "./plans-session-title.mjs";
import { plansSkillGateCommand } from "./plans-skill-gate.mjs";
import { identifyRepositoryRoot } from "./repository-source-refresh.mjs";
import { getHarnessProvider, hasHarnessProvider } from "../harnesses/registry.mjs";
import { formatSandboxBlock, sandboxBlockJson, sandboxHarnessRunning, sandboxPreflight } from "./sandbox-preflight.mjs";
import { createGuardedFile } from "./guarded-file.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";
import { isCurrentCheckout } from "../../modules/repositories/worktree-guards.mjs";
import { approvedWorktreeFolder } from "../../modules/repositories/command-approval.mjs";
import { STATE_ROOT } from "./roots.mjs";

const PLANS_USAGE = [
  "usage: roborepo plans init [--worktree-root <path>] [--repo-name <name>] [--json]",
  "       roborepo plans show <plan> [--out <folder>] [--local] [--json]",
  "       roborepo plans save <file.md> [--json]",
  "       roborepo plans approve <plan> --commit <sha> --confirmed-by <who> [--json]",
  "       roborepo plans config namespaces <file.json> [--json]",
  "       roborepo plans validate [<plan>] [--json]",
  "       roborepo plans promote|submit|reopen|close <plan> [--base <branch>] [--json]",
  "       roborepo plans start <plan> --worktree <name> [--base <branch>] [--json]",
  "       roborepo plans archive <plan> --reason <text> [--base <branch>] [--json]",
  "       roborepo plans preflight|approval|landed <plan> [--base <branch>] [--json]",
  "       roborepo plans report <plan> --command <plan-command> [--outcome done|not-done] [--next plan-archive] [--base <branch>] [--harness <id> [--current-title <title>]]",
  "       roborepo plans sync-base [--continue] [--base <branch>] [--json]",
  "       roborepo plans stop-servers <plan> [--dry-run] [--json]",
  "       roborepo plans session-title --harness <id>   (hook: reads the hook input on stdin)",
  "       roborepo plans skill-gate --harness <id>      (hook: reads the hook input on stdin)",
  "       roborepo plans repair <root> [--dry-run]",
  "       roborepo plans order place <plan> [--top|--bottom] [--json]",
].join("\n");

export function plansCommand(args) {
  const [sub, ...rest] = args;
  stopIfSandboxBlocks(sub, args);
  if (sub === "init") return plansInitCommand(rest);
  if (sub === "show") return plansShowCommand(rest);
  if (sub === "save") return plansSaveCommand(rest);
  if (sub === "approve") return plansApproveCommand(rest);
  if (sub === "config") return plansConfigCommand(rest);
  if (sub === "repair") return plansRepairCommand(rest);
  if (sub === "validate") return plansValidateCommand(rest);
  if (sub === "order") return plansOrderCommand(rest);
  if (LIFECYCLE_MODEL.transition(sub)) return plansTransitionCommand(sub, rest);
  if (sub === "preflight") return plansPreflightCommand(rest);
  if (sub === "merge-readiness") return plansMergeReadinessCommand(rest);
  if (sub === "approval") return plansApprovalCommand(rest);
  if (sub === "landed") return plansLandedCommand(rest);
  if (sub === "report") return plansReportCommand(rest);
  if (sub === "sync-base") return plansSyncBaseCommand(rest);
  if (sub === "stop-servers") return plansStopServersCommand(rest);
  if (sub === "session-title") return plansSessionTitleCommand(rest);
  if (sub === "skill-gate") return plansSkillGateCommand(rest);
  console.error(`unknown: roborepo plans ${sub ?? ""}`.trim());
  console.error(PLANS_USAGE);
  process.exit(2);
}

// The subcommands that commit to the plans store. Each stops before changing anything when a sandbox
// would refuse the store's Git writes. Network trouble does not stop them: they commit locally and
// report `synchronized: false`, so a plan run continues offline.
const STORE_WRITES = new Set(["save", "approve", "config", "order"]);

// Flags that name a folder. An approval hook never approves a command that carries one, so the
// blocked message must not say it will.
const FOLDER_FLAGS = ["--worktree-root", "--repo-name"];

function stopIfSandboxBlocks(sub, args) {
  const cwd = process.cwd();
  let block = null;
  if (sub === "init") {
    const hookApproved = !args.some((arg) => FOLDER_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
    block = sandboxPreflight({ cwd, commandWords: ["plans", ...args], git: { worktrees: true }, remote: "origin", push: true, hookApproved });
  } else if (sub === "sync-base") {
    block = sandboxPreflight({ cwd, commandWords: ["plans", ...args], git: { index: true } });
  } else if (STORE_WRITES.has(sub) || LIFECYCLE_MODEL.transition(sub)) {
    const store = locateStore(cwd);
    if (store && !store.missing) block = sandboxPreflight({ cwd, commandWords: ["plans", ...args], git: {}, paths: [store.adminDir, store.root] });
  }
  if (!block) return;
  if (args.includes("--json")) console.log(JSON.stringify({ ok: false, error: sandboxBlockJson(block) }, null, 2));
  else console.error(formatSandboxBlock(block));
  process.exit(1);
}

// Splits `--flag value` options from positionals. Flags in `valued` consume the next argument.
// `inline` names the valued flags whose value, the last one given, came as `--flag=value`.
function parseArgs(args, valued = []) {
  const flags = {};
  const positional = [];
  const inlineFlags = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (valued.includes(name)) {
      flags[name] = inline ?? args[(i += 1)];
      if (inline === undefined) inlineFlags.delete(name);
      else inlineFlags.add(name);
    } else flags[name] = true;
  }
  return { flags, positional, inline: inlineFlags };
}

function failDomain(err, json) {
  if (!err?.code) throw err;
  if (json) {
    const { code, message, resolution, details, findings, repair, evidence } = err;
    console.log(JSON.stringify({ ok: false, error: { code, message, resolution, details, findings, repair, evidence } }, null, 2));
  } else {
    console.error(`error: ${err.message}`);
    if (err.resolution) console.error(err.resolution);
    for (const detail of err.details || []) console.error(`  ${detail}`);
  }
  process.exit(1);
}

// Exit status: 0 when no blocking finding remains, 1 when one does or the plan cannot be resolved.
function plansValidateCommand(args) {
  const { flags, positional } = parseArgs(args);
  let result;
  try {
    result = validateRepositoryPlans({ selector: positional[0] || null });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const plan of result.plans) {
      if (plan.findings.length === 0) continue;
      console.log(`${plan.relativePath}${plan.id ? ` (${plan.id})` : ""}`);
      for (const item of plan.findings) console.log(`  ${item.severity.padEnd(8)} ${item.code}: ${item.message}`);
    }
    if (result.repositoryFindings.length) console.log("repository");
    for (const item of result.repositoryFindings) console.log(`  ${item.severity.padEnd(8)} ${item.code}: ${item.message}`);
    const { plans, findings, blocking } = result.summary;
    console.log(`${plans} plan${plans === 1 ? "" : "s"} checked in ${result.repository.name}: ${findings} finding${findings === 1 ? "" : "s"}, ${blocking} blocking.`);
  }
  // exitCode rather than exit(): the report can outgrow a pipe buffer, and exit() would cut it off.
  if (result.summary.blocking > 0) process.exitCode = 1;
}

// Records a Backlog plan's place in its namespace order. Without a position, a plan connected to a
// ranked plan is written where the effective order puts it, and a plan that is not ranked stays
// unprioritized.
// Exit status: 0 when the result is recorded (staying unprioritized included), 1 when refused, 2 on
// a usage error.
async function plansOrderCommand(args) {
  const [verb, ...rest] = args;
  const { flags, positional } = parseArgs(rest);
  if (verb !== "place" || !positional[0] || (flags.top && flags.bottom)) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await placePlan({ store: requireStore(), selector: positional[0], position: flags.top ? "top" : flags.bottom ? "bottom" : null });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }
  const descriptions = {
    attached: "attached to its ranked prerequisites",
    ranked: "already ranked",
    top: "placed at the top",
    bottom: "placed at the bottom",
    unprioritized: "left in Needs prioritization",
  };
  console.log(`plan: ${result.plan.path} (${result.plan.id}), namespace ${result.plan.namespace}: ${descriptions[result.placed]}`);
  if (result.ignoredPosition) console.log(`--${result.ignoredPosition} ignored: a plan connected to a ranked plan stays with its group.`);
  for (const move of result.moves) console.log(`automatic ${move.kind === "attached" ? "attachment" : "move"}: ${move.id} now at position ${move.to + 1}`);
  console.log(result.order.join(" "));
  printSyncState(result);
}

// Every lifecycle transition the manifest declares. Exit status: 0 when the post-commit validator
// approves, 1 when a precondition or gate refuses or a check fails, 2 on a usage error.
async function plansTransitionCommand(transition, args) {
  const { flags, positional } = parseArgs(args, ["worktree", "base", "reason"]);
  if (!positional[0] || (transition === "start" && !flags.worktree) || (transition === "archive" && !flags.reason)) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await transitionPlan({ transition, selector: positional[0], worktree: flags.worktree, reason: flags.reason, base: flags.base || "main" });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const { lifecycle } = result.plan;
    console.log(`plan: ${result.plan.path}${result.plan.id ? ` (${result.plan.id})` : ""}`);
    if (result.worktree) console.log(`worktree: ${result.worktree.name}${result.worktree.branch ? ` on ${result.worktree.branch}` : ""}`);
    console.log(`${transition}: ${lifecycle.from} -> ${lifecycle.to}, ${result.commit ? `committed ${result.commit.slice(0, 12)}` : "already recorded"}`);
    printSyncState(result);
    for (const dependent of result.references?.cleared || []) console.log(`dependency cleared: ${dependent}`);
    for (const link of result.staleLinks) console.log(`stale link to ${result.plan.from}: ${link}`);
    printFailedChecks(result.checks);
    console.log(result.verdict);
  }
  if (result.verdict !== "APPROVED") process.exit(1);
}

// Exit status: 0 when implementation is complete, 1 when a check fails or the plan cannot be resolved.
function plansPreflightCommand(args) {
  const { flags, positional } = parseArgs(args, ["base"]);
  if (!positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = runFromPrimary(positional[0], (context) => completionPreflight({ ...context, base: flags.base || "main" }));
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`plan: ${result.plan.path}${result.plan.id ? ` (${result.plan.id})` : ""}`);
    printFailedChecks(result.checks);
    console.log(result.ok ? "implementation complete" : "implementation incomplete");
  }
  if (!result.ok) process.exit(1);
}

// Exit status: 0 when the recorded approval is fresh, 1 otherwise.
function plansApprovalCommand(args) {
  const { flags, positional } = parseArgs(args, ["base"]);
  if (!positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = runFromPrimary(positional[0], (context) => approvalFreshness({ ...context, base: flags.base || "main" }));
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`plan: ${result.plan.path}${result.plan.id ? ` (${result.plan.id})` : ""}`);
    console.log(`approval: ${result.state}${result.reason ? ` (${result.reason})` : ""}`);
    console.log(`review: ${result.review.state}${result.review.reason ? ` (${result.review.reason})` : ""}`);
    for (const changed of result.review.changedPaths || []) console.log(`  changed since review: ${changed}`);
    // Base changes are informational once the review is complete, and after a squash merge they
    // include the whole landed branch, so the text output gives only a count.
    const baseChanged = result.review.baseChangedPaths?.length || 0;
    if (baseChanged) console.log(`  changed on base since review: ${baseChanged} path${baseChanged === 1 ? "" : "s"} (list with --json)`);
    // Clean merges of base are not listed: only commits someone wrote need another look.
    for (const item of result.authoredCommits || []) console.log(`  authored: ${item.commit.slice(0, 12)} (${item.paths.length} path${item.paths.length === 1 ? "" : "s"})`);
    for (const changed of result.changedPaths || []) console.log(`  changed: ${changed}`);
  }
  if (result.state !== "fresh") process.exit(1);
}

function runsInPlanWorktree(primary, record) {
  const worktree = record.plan.worktree ? linkedWorktreeNamed(primary, record.plan.worktree) : null;
  return Boolean(worktree) && isCurrentCheckout(worktree.path, process.cwd());
}

// Exit status: 0 whenever the plan resolves, because the status line is information rather than a
// gate; 1 with only the reason when it does not; 2 on a usage error. Read-only.
async function plansReportCommand(args) {
  const { flags, positional, inline } = parseArgs(args, ["command", "outcome", "base", "next", "harness", "current-title"]);
  // An option given without a value, or followed by another option, is a usage error, never its
  // default. A current title may be empty: a session with no title has none to pass. One given as
  // `--current-title=<title>` may also start with "--", since it cannot be a following option.
  const missingValue = ["command", "outcome", "base", "next", "harness"].some((name) => name in flags && (!flags[name] || flags[name].startsWith("--")))
    || ("current-title" in flags && (typeof flags["current-title"] !== "string" || (!inline.has("current-title") && flags["current-title"].startsWith("--"))));
  const outcome = flags.outcome ?? "done";
  const next = flags.next ?? null;
  const harness = flags.harness ?? null;
  // A current title means nothing without the harness that would rename the session.
  const badHarness = harness !== null ? !hasHarnessProvider(harness) : "current-title" in flags;
  if (missingValue || badHarness || !positional[0] || !REPORT_COMMANDS.includes(flags.command) || !REPORT_OUTCOMES.includes(outcome) || (next !== null && !REPORT_NEXT.includes(next))) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  const session = harness === null ? null : {
    renames: getHarnessProvider(harness).manifest.capabilities.includes("session-title-rename"),
    currentTitle: flags["current-title"] ?? null,
  };
  // A path stops naming the plan once it moves, so a retry reselects it by its id.
  let selector = positional[0];
  const report = async () => {
    const primary = primaryCheckout(process.cwd());
    const snapshot = buildRepositoryPlanSnapshot({ cwd: process.cwd() });
    const record = selectRepositoryPlan(snapshot, selector, { cwd: process.cwd() });
    selector = record.plan.id || selector;
    // The Plans page names a repo by its registry display name, so the report's prompts do too.
    const repositoryName = identifyRepositoryRoot(primary)?.displayName || snapshot.repository.name;
    const lines = await reportLines({ primary, snapshot, record, repositoryName, command: flags.command, outcome, next, base: flags.base || "main", session });
    return { ...lines, leaveWorktreeFor: flags.command === "plan-review" && runsInPlanWorktree(primary, record) ? primary : null };
  };
  let result;
  // Another session can move a plan while it is read: between the snapshot and a later read of its
  // file (ENOENT), or between the folder scans, which then miss it (PLAN_NOT_FOUND). A fresh
  // snapshot finds it in its new folder; a plan that is really missing fails on the last attempt.
  for (let attempt = 1; !result; attempt += 1) {
    try {
      result = await report();
    } catch (err) {
      if (["ENOENT", "PLAN_NOT_FOUND"].includes(err?.code) && attempt < 3) continue;
      return failDomain(err, false);
    }
  }
  // Text only: the one reader is an agent that copies these lines into its report. A `--json` left
  // over from older instructions is accepted and ignored, so a session mid-run does not fail on it.
  console.log(result.statusLine);
  for (const step of result.nextSteps) console.log(`\nNext step${step.label ? `, ${step.label}` : ""}:\n\n${step.prompt}`);
  if (result.record.length) console.log(`\n${result.record.join("\n")}`);
  if (result.leaveWorktreeFor) {
    console.log(`\nFor this session, not the report: make ${result.leaveWorktreeFor} the working directory again. \`roborepo delivery wrap-up\` keeps a worktree while an agent session works in it.`);
  }
  // The title decision is the last line whenever a harness is named: earlier lines carry plan paths
  // and prompts, which a repo controls and could shape like this line, so the agent acts on the
  // last line only. Its label differs from the `Session title:` line inside a next-step prompt,
  // which names the next session, not this one.
  if (!session) return;
  // When the Git host was unavailable, a note goes just before the title line: a piped or chained
  // command loses the sandbox exemption `roborepo plans *` has, and the title would silently lack its
  // reviewer badges. A plan path shaped like the note can at most cause one harmless rerun.
  const unread = result.badgesUnreadReason;
  if (unread) console.log(`\nReviewer badges not read: ${unread}. If this report was piped or chained, run it once more as a plain command of its own and use that run's last line.`);
  console.log(`${unread ? "" : "\n"}${sessionTitleLine(result.sessionTitle, session)}`);
}

function sessionTitleLine(title, session) {
  if (typeof title === "string") return `Rename this session to: ${title}`;
  // The report cannot read the session's title itself, so a renaming harness that left it out is
  // told how to get the mark.
  if (session.renames && session.currentTitle === null) {
    return "Session title not marked: run this report again with --current-title=\"<this session's current title>\" to get the marked title.";
  }
  return "Session title unchanged.";
}

// Exit status: 0 when the plan's branch landed on the base branch, 1 otherwise. Read-only.
async function plansLandedCommand(args) {
  const { flags, positional } = parseArgs(args, ["base"]);
  if (!positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await runFromPrimary(positional[0], async (context) => ({
      plan: { id: context.record.plan.id, path: context.record.plan.relativePath },
      ...(await planLanding({ ...context, base: flags.base || "main" })),
    }));
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`plan: ${result.plan.path}${result.plan.id ? ` (${result.plan.id})` : ""}`);
    console.log(result.landed
      ? `landed: yes${result.absorbingCommit ? ` (absorbed by ${result.absorbingCommit}${result.reused ? ", recorded commit verified" : ""})` : ` (${result.reason})`}`
      : `landed: unconfirmed (${result.reason})`);
  }
  if (!result.landed) process.exit(1);
}

// Exit status: 0 when the branch is up to date, merged, or already landed in base, 1 when conflicts
// pause the merge or a precondition refuses.
async function plansSyncBaseCommand(args) {
  const { flags } = parseArgs(args, ["base"]);
  let result;
  try {
    result = await syncBase({ base: flags.base || "main", continueMerge: Boolean(flags.continue) });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const update = result.baseUpdate;
    if (update?.moved) console.log(`${result.base}: fast-forwarded to ${update.upstream} at ${update.to.slice(0, 12)}`);
    if (update?.fetch === "failed") console.log(`${result.base}: the fetch failed, so it was compared with ${update.upstream} as of the last fetch`);
    console.log(`${result.branch}: ${result.state}${result.commit ? ` at ${result.commit.slice(0, 12)}` : ""}`);
    if (result.state === "landed") console.log(`${result.base} already absorbed ${result.branch}${result.absorbingCommit ? ` at ${result.absorbingCommit.slice(0, 12)}` : ""}, so nothing was merged.`);
    for (const conflict of result.conflicts) console.log(`conflict: ${conflict}`);
    if (result.state === "conflicts") console.log("Resolve the conflicts, stage them, run the checks, then run `roborepo plans sync-base --continue`.");
  }
  if (result.state === "conflicts") process.exit(1);
}

// A gate's inputs: the code repository's main checkout, and the plan's record from the store.
function runFromPrimary(selector, run) {
  const primary = primaryCheckout(process.cwd());
  const record = selectRepositoryPlan(buildRepositoryPlanSnapshot({ cwd: process.cwd() }), selector, { cwd: process.cwd() });
  return run({ primary, record });
}

// A commit the remote has not accepted is kept and reported, so a sandboxed run continues.
function printSyncState(result) {
  console.log(result.synchronized ? "synchronized" : `not synchronized: ${result.reason || "the remote could not be reached"}. The commit is kept, and the next change or \`roborepo plans init\` pushes it once the remote can be reached and accepts it.`);
}

async function plansInitCommand(args) {
  const { flags } = parseArgs(args, ["worktree-root", "repo-name"]);
  let result;
  try {
    // Loaded only when origin does not answer: it names a bot that was never invited to the repo.
    const explainUnreachable = async ({ cwd }) => (await import("./forge-identity.mjs")).explainBotRepoAccess({ cwd });
    // Under a harness sandbox the command may run approved without a prompt, and the folder comes from
    // the fetched plans config, which the repo controls, so it must be one the user chose. A run given
    // --worktree-root is never approved without the user (the approval hook refuses folder flags).
    const approveFolder = sandboxHarnessRunning() && !flags["worktree-root"]
      ? ({ folder, primary }) => approvedWorktreeFolder(folder, { primary, stateRoot: STATE_ROOT })
      : null;
    result = await initStore({ worktreeRoot: flags["worktree-root"] || "~/.worktrees", repoName: flags["repo-name"] || null, explainUnreachable, approveFolder });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`plans ${result.state}: ${result.path} on ${result.branch}, synchronized`);
}

async function plansShowCommand(args) {
  const { flags, positional } = parseArgs(args, ["out"]);
  if (!positional[0] || ("out" in flags && (!flags.out || flags.out.startsWith("--")))) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  try {
    const store = requireStore();
    const sync = flags.local
      ? { synchronized: false, reason: "remote synchronization skipped (--local)" }
      : await refreshStore(store).catch((err) => {
        if (!err?.code) throw err;
        return { synchronized: false, reason: err.message };
      });
    const record = selectRepositoryPlan(buildRepositoryPlanSnapshot({ cwd: store.root }), positional[0], { cwd: process.cwd() });
    const markdown = fs.readFileSync(record.absolutePath, "utf8");
    const copy = flags.out ? exportPlan(flags.out, path.basename(record.absolutePath), markdown) : null;
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, id: record.plan.id, path: record.plan.relativePath, lifecycle: record.plan.lifecycle, synchronized: sync.synchronized, reason: sync.reason, ...(copy ?? { markdown }) }, null, 2));
      return;
    }
    if (!flags.local && !sync.synchronized) console.error(`not synchronized: ${sync.reason}`);
    if (copy) console.log(`Wrote ${copy.file}\nNext, once it is edited, alone in its shell call: ${copy.saveCommand}`);
    else process.stdout.write(markdown);
  } catch (err) {
    return failDomain(err, flags.json);
  }
}

function exportPlan(folder, name, markdown) {
  try {
    const file = createGuardedFile(folder, name, markdown);
    return { file, saveCommand: `roborepo plans save ${shellQuote(file)}` };
  } catch (err) {
    throw domainError("INVALID_CHANGE", err.message);
  }
}

async function plansSaveCommand(args) {
  const { flags, positional } = parseArgs(args);
  if (!positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await savePlan({ markdown: readInputFile(positional[0]), filename: positional[0] });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }
  console.log(`${result.action === "unchanged" ? "unchanged" : `${result.action}d`}: ${result.path} (${result.id})`);
  printSyncState(result);
}

async function plansApproveCommand(args) {
  const { flags, positional } = parseArgs(args, ["commit", "confirmed-by"]);
  if (!positional[0] || !flags.commit || !flags["confirmed-by"]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await approvePlan({ selector: positional[0], commit: flags.commit, confirmedBy: flags["confirmed-by"] });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }
  console.log(`approved: ${result.path} at ${result.commit}, confirmed by ${result.confirmedBy}`);
  printSyncState(result);
}

async function plansConfigCommand(args) {
  const [verb, ...rest] = args;
  const { flags, positional } = parseArgs(rest);
  if (verb !== "namespaces" || !positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    let namespaces;
    try {
      namespaces = JSON.parse(readInputFile(positional[0]));
    } catch (err) {
      if (err?.code) throw err;
      throw domainError("INVALID_CHANGE", `${positional[0]} is not valid JSON.`);
    }
    result = await setConfigNamespaces({ namespaces });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }
  console.log(`namespaces: ${result.namespaces.join(", ") || "(none)"}`);
  printSyncState(result);
}

function readInputFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    throw domainError("INVALID_CHANGE", `${file} could not be read (${err?.code || "unknown"}).`);
  }
}

function printFailedChecks(checks) {
  for (const check of checks.filter((item) => !item.ok)) {
    console.log(`check ${check.n} failed (${check.name}): ${check.observed}`);
    console.log(`  fix: ${check.fix}`);
  }
}

// Exit status: 0 when every server stopped (or there was none), 1 when one survived SIGTERM, could
// not be signalled, or the plan cannot be resolved.
async function plansStopServersCommand(args) {
  const { flags, positional } = parseArgs(args);
  if (!positional[0]) {
    console.error(PLANS_USAGE);
    process.exit(2);
  }
  let result;
  try {
    result = await stopPlanServers({ selector: positional[0], dryRun: Boolean(flags["dry-run"]) });
  } catch (err) {
    return failDomain(err, flags.json);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`plan: ${result.plan.path}${result.plan.id ? ` (${result.plan.id})` : ""}`);
    console.log(`worktree: ${result.worktree?.path || result.worktree?.name || "none"}`);
    if (result.reason) console.log(result.reason);
    for (const warning of result.warnings) console.log(`warning: ${warning}`);
    for (const server of result.servers) {
      const ports = server.ports.map((port) => `:${port}`).join(" ");
      console.log(`${server.result}: pid ${server.pid} ${server.command} ${ports}${server.error ? ` (${server.error})` : ""}`);
    }
    for (const session of result.sessions) console.log(`left alone: pid ${session.pid} ${session.agent} session`);
    if (result.supported && !result.reason && result.servers.length === 0) console.log("no servers running in the worktree");
  }
  if (!result.ok) process.exit(1);
}

async function plansRepairCommand(args) {
  const dryRun = args.includes("--dry-run");
  const root = args.find((arg) => !arg.startsWith("--"));
  if (!root) {
    console.error("usage: roborepo plans repair <root> [--dry-run]");
    process.exit(2);
  }
  const resolvedRoot = path.resolve(root.replace(/^~(?=$|\/)/, os.homedir()));
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    console.error(`error: ${root} is not a readable directory`);
    process.exit(2);
  }
  if (!dryRun) {
    // Repair writes into every store below the root, so the approval hook never approves it: a
    // blocked run tells the agent to escalate and leaves the approval to the user.
    const stores = findPlansMissingFrontmatter(resolvedRoot).affected.map((item) => item.store);
    const block = sandboxPreflight({ cwd: resolvedRoot, commandWords: ["plans", "repair", ...args], paths: [...new Set(stores.flatMap((store) => [store.adminDir, store.root]))], hookApproved: false });
    if (block) {
      console.error(formatSandboxBlock(block));
      process.exit(1);
    }
  }
  const { repaired, errors } = await repairPlansMissingFrontmatter(resolvedRoot, { dryRun });
  if (repaired.length === 0) {
    console.log("no plan docs missing frontmatter found.");
  } else {
    const verb = dryRun ? "would scaffold frontmatter for" : "scaffolded frontmatter for";
    console.log(`${verb} ${repaired.length} plan doc${repaired.length === 1 ? "" : "s"}:`);
    for (const item of repaired) console.log(`  ${item.repository}: ${item.relativePath}`);
  }
  for (const err of errors) console.error(`warning: ${err.root || err.repository}: ${err.error}`);
  if (errors.length > 0) process.exit(1);
}

function plansMergeReadinessCommand(args) {
  const { flags, positional } = parseArgs(args, ["base"]);
  if (positional.length !== 1 || Object.keys(flags).some((name) => !["base", "json"].includes(name)) || (Object.hasOwn(flags, "base") && (typeof flags.base !== "string" || !flags.base || flags.base.startsWith("--")))) {
    console.error("usage: roborepo plans merge-readiness <plan> [--base <branch>] [--json]");
    process.exit(2);
  }
  let result;
  try { result = runFromPrimary(positional[0], (context) => mergeReadiness({ ...context, base: flags.base || "main" })); }
  catch (error) { return failDomain(error, flags.json); }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else {
    printFailedChecks(result.checks);
    console.log(result.ok ? `ready at ${result.assessedTip}` : "merge readiness refused");
  }
  if (!result.ok) process.exit(1);
}
