import { spawn } from "node:child_process";
import path from "node:path";
import { createDeliveryWorktree, fetchTrackingRefs, formatOtherWorktrees, formatWorktreeCreated, updatePullRequest } from "../../modules/delivery/operations.mjs";
import { NEW_WORKTREE_SWEEP_MS, sweepOtherWorktrees } from "../../modules/delivery/other-worktrees.mjs";
import { getHarnessProvider, hasHarnessProvider } from "../harnesses/registry.mjs";
import { agentIdentityPackageEnabled } from "./agent-identity-package.mjs";
import { isDeniedSecret, readBodyFile, readGuardedFile, bodyRoots } from "./guarded-file.mjs";
import { harnessArg, readHookStdin } from "./hook-command-input.mjs";
import { STATE_ROOT, appRoot } from "./roots.mjs";
import { followUpNote, recordTurnStart, RECORD_UNWRITABLE, refreshAccountNames, renewClaim } from "../../modules/delivery/follow-up.mjs";
import { ciExitCode, ciReport, formatCiReport } from "../../modules/delivery/ci-status.mjs";
import { deliveryNext, deliveryNextExitCode, deliveryNextJson, formatDeliveryNext, shellWord } from "../../modules/delivery/next-action.mjs";
import { requestReviews } from "../../modules/delivery/review-requests.mjs";
import { formatReviewThreads, formatThreadWrite, reviewThreadsReport, writeReviewThread } from "../../modules/delivery/review-threads.mjs";
import { formatPullRequestOpened, openPullRequest } from "../../modules/delivery/pr-open.mjs";
import { formatMoveEdits, moveEdits } from "../../modules/delivery/move-edits.mjs";
import { formatUpdateMain, updateMain } from "../../modules/delivery/update-main.mjs";
import { formatPostMerge, postMerge } from "../../modules/delivery/post-merge-commands.mjs";
import { formatWrapUp, wrapUp } from "../../modules/delivery/wrap-up.mjs";
import { commitPaths, formatCommit } from "../../modules/delivery/commit.mjs";
import { resolveWorktreeFolder } from "../../modules/repositories/worktree-folder.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";
import { formatSandboxBlock, sandboxBlockJson, sandboxHarnessRunning, sandboxPreflight } from "./sandbox-preflight.mjs";

// GitHub keeps job logs on storage servers outside its own hosts. Codex's network rules open only the
// forge's hosts, and Codex ends the whole command when it asks for another, escalated or not, so a
// failing check left the command with no output at all. Under such a harness no log is asked for.
const logsUnread = () => (sandboxHarnessRunning() ? "this harness's sandbox ends a command that contacts the server that keeps logs" : null);

// What each Git-writing delivery command writes and which remote it contacts, checked before it
// changes anything. Returns true, after printing the block, when a sandbox would stop the command.
function stoppedBySandbox(operation, args, { remote = null, git, folder = false, extraPaths = [] }) {
  const cwd = process.cwd();
  const paths = [...(folder ? [resolveWorktreeFolder(cwd, { stateRoot: STATE_ROOT })?.folder].filter(Boolean) : []), ...extraPaths];
  const block = sandboxPreflight({ cwd, commandWords: ["delivery", operation, ...args], git, paths, remote });
  if (!block) return false;
  if (args.includes("--json")) console.log(JSON.stringify({ ok: false, status: "error", reason: formatSandboxBlock(block), error: sandboxBlockJson(block) }, null, 2));
  else console.error(formatSandboxBlock(block));
  process.exitCode = 1;
  return true;
}

const UPDATE_MAIN_USAGE = "Usage: roborepo delivery update-main [<remote>] [--base <branch>] [--json]";

// `--name value` options (each at most once) and `--flag` switches; anything else is positional.
// Throws `usage` for an unknown option, a repeated one, or a value that is missing or looks like an
// option.
function parseOptions(args, { values = [], flags = [] }, usage) {
  const options = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    const name = arg.replace(/^--/, "");
    if (!arg.startsWith("--") || name in options) throw new Error(usage);
    if (flags.includes(name)) { options[name] = true; continue; }
    const value = args[index + 1];
    if (!values.includes(name) || value === undefined || value.startsWith("-")) throw new Error(usage);
    options[name] = value;
    index += 1;
  }
  return { options, positional };
}

// Prints one report for every outcome, refusals included, and exits 1 for a refusal or error.
async function updateMainCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["base"], flags: ["json"] }, UPDATE_MAIN_USAGE);
    if (positional.length > 1) throw new Error(UPDATE_MAIN_USAGE);
    if (stoppedBySandbox("update-main", args, { remote: positional[0] ?? "origin", git: { common: true } })) return;
    const report = await updateMain(process.cwd(), positional[0] ?? "origin", { base: options.base ?? null });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(formatUpdateMain(report));
    else console.error(formatUpdateMain(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const WRAP_UP_USAGE = "Usage: roborepo delivery wrap-up [--branch <name> [--closed] | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]";

// Prints one report. Exits 1 when any step refused or failed.
async function wrapUpCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["branch", "plan", "remote", "base"], flags: ["json", "dry-run", "closed"] }, WRAP_UP_USAGE);
    if (positional.length > 0 || (options.branch && options.plan) || (options.closed && !options.branch)) throw new Error(WRAP_UP_USAGE);
    if (!options["dry-run"] && stoppedBySandbox("wrap-up", args, { remote: options.remote ?? "origin", git: { worktrees: true, common: true }, folder: true })) return;
    const report = await wrapUp({
      cwd: process.cwd(),
      branch: options.branch ?? null,
      plan: options.plan ?? null,
      remote: options.remote ?? "origin",
      base: options.base ?? null,
      closed: Boolean(options.closed),
      dryRun: Boolean(options["dry-run"]),
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatWrapUp(report, { command: ["roborepo", "delivery", "wrap-up", ...args.filter((arg) => arg !== "--dry-run")].map(shellQuote).join(" ") }));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const POST_MERGE_USAGE = "Usage: roborepo delivery post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json]";

// Prints each repo post-merge command to stderr before it runs, then one report. Exits 1 when any
// step refused or failed.
async function postMergeCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["branch", "plan", "remote", "base"], flags: ["json"] }, POST_MERGE_USAGE);
    if (positional.length > 0 || Boolean(options.branch) === Boolean(options.plan)) throw new Error(POST_MERGE_USAGE);
    const report = await postMerge({
      cwd: process.cwd(),
      branch: options.branch ?? null,
      plan: options.plan ?? null,
      remote: options.remote ?? "origin",
      base: options.base ?? null,
      deps: { onCommandStart: (command) => console.error(`Running post-merge command "${command.name}": ${command.argv.join(" ")}`) },
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatPostMerge(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const CI_USAGE = "Usage: roborepo delivery ci [--wait] [--all] [--timeout <seconds>] [--json]";

// Prints one report. Exits 0 for a pass, 2 while CI is still running, and 1 for any other state or a
// refusal.
async function ciCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["timeout"], flags: ["wait", "all", "json"] }, CI_USAGE);
    if (positional.length > 0 || (options.timeout !== undefined && !/^[1-9][0-9]{0,5}$/.test(options.timeout))) throw new Error(CI_USAGE);
    const report = await ciReport(process.cwd(), {
      wait: Boolean(options.wait), all: Boolean(options.all), stateRoot: STATE_ROOT, logsUnread: logsUnread(),
      ...(options.timeout === undefined ? {} : { timeoutMs: Number(options.timeout) * 1000 }),
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatCiReport(report));
    process.exitCode = ciExitCode(report);
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const NEXT_USAGE = "Usage: roborepo delivery next [--remote <name>] [--base <branch>] [--branch <name>] [--title <title>] [--body-file <file>] [--timeout <seconds>] [--retry-run <run-id>] [--base-result <check>=<fails|passes>]... [--reset-fixes] [--resolved] [--stacked] [--json]";

// Does every delivery step that needs no judgment, then prints one `next:` line, always last. Exits 0
// once CI passed at the pushed commit, 2 when the command should be run again, and 1 for every other
// next action and every refusal.
async function nextCommand(args) {
  const json = args.includes("--json");
  try {
    // The one option that repeats, once per check.
    const baseResults = [];
    const rest = [];
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] !== "--base-result") { rest.push(args[index]); continue; }
      const answer = /^(.+)=(fails|passes)$/.exec(args[index + 1] ?? "");
      if (!answer) throw new Error(NEXT_USAGE);
      baseResults.push({ check: answer[1], fails: answer[2] === "fails" });
      index += 1;
    }
    const { options, positional } = parseOptions(rest, { values: ["remote", "base", "branch", "title", "body-file", "timeout", "retry-run"], flags: ["reset-fixes", "resolved", "stacked", "json"] }, NEXT_USAGE);
    const badNumber = (options.timeout !== undefined && !/^[1-9][0-9]{0,5}$/.test(options.timeout))
      || (options["retry-run"] !== undefined && !(/^[1-9][0-9]*$/.test(options["retry-run"]) && Number.isSafeInteger(Number(options["retry-run"]))));
    if (positional.length > 0 || badNumber || options.title?.trim() === "" || options.branch?.trim() === "") throw new Error(NEXT_USAGE);
    const remote = options.remote ?? "origin";
    // With --branch the run writes what `delivery worktree` writes; otherwise a fetch, and the index
    // and shared Git folder a merge or fast-forward writes.
    const writes = options.branch ? { remote, git: { worktrees: true }, folder: true } : { remote, git: { common: true, index: true } };
    if (stoppedBySandbox("next", args, writes)) return;
    const carried = ["remote", "base", "timeout"].filter((name) => options[name] !== undefined).map((name) => ` --${name} ${shellWord(options[name])}`).join("") + (options.stacked ? " --stacked" : "");
    const outcome = await deliveryNext(process.cwd(), {
      stateRoot: STATE_ROOT, logsUnread: logsUnread(), remote: options.remote, base: options.base ?? null, branch: options.branch ?? null, title: options.title ?? null,
      body: options["body-file"] ? readBodyFile(options["body-file"]) : null,
      ...(options.timeout === undefined ? {} : { timeoutMs: Number(options.timeout) * 1000 }),
      retryRun: options["retry-run"] ?? null, baseResults, resetFixes: Boolean(options["reset-fixes"]), resolved: Boolean(options.resolved), stacked: Boolean(options.stacked), carry: carried,
      sweep: ({ baseRef }) => sweepOtherWorktrees({ cwd: process.cwd(), stateRoot: STATE_ROOT, baseRef, budgetMs: NEW_WORKTREE_SWEEP_MS }),
      // Stderr, so stdout holds only the result.
      onWait: (line) => console.error(line),
    });
    console.log(json ? JSON.stringify(deliveryNextJson(outcome), null, 2) : formatDeliveryNext(outcome));
    process.exitCode = deliveryNextExitCode(outcome);
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const REVIEW_THREADS_USAGE = "Usage: roborepo delivery review-threads list [--json] | reply <thread-id> --body-file <file> [--json] | resolve <thread-id> [--json]";

// `list` prints the comments an agent may read, and only a count and links for the rest. `reply` and
// `resolve` write to one thread on the current pull request as the agent's account. Exits 1 for a
// refusal or error.
async function reviewThreadsCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["body-file"], flags: ["json"] }, REVIEW_THREADS_USAGE);
    const [action, threadId, ...extra] = positional;
    const context = { stateRoot: STATE_ROOT, packageEnabled: agentIdentityPackageEnabled };
    let report;
    if (action === "list" && threadId === undefined && !options["body-file"]) {
      report = await reviewThreadsReport(process.cwd(), context);
      console.log(json ? JSON.stringify(report, null, 2) : formatReviewThreads(report));
      return;
    }
    const valid = threadId !== undefined && extra.length === 0
      && ((action === "reply" && options["body-file"]) || (action === "resolve" && !options["body-file"]));
    if (!valid) throw new Error(REVIEW_THREADS_USAGE);
    const body = action === "reply" ? readBodyFile(options["body-file"], { label: "Reply body file" }) : null;
    report = await writeReviewThread(process.cwd(), threadId, action, { ...context, body });
    console.log(json ? JSON.stringify(report, null, 2) : formatThreadWrite(report));
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const FOLLOW_UP_USAGE = "Usage: roborepo delivery follow-up (--harness <id> --turn <start|end> | --claim <code>)";
const REFRESH_ACCOUNTS = "refresh-accounts";

// With `--claim`, renews a follow-up's claim, exits 1 when the pull request is taken, and exits 2 when
// the record cannot be written (a chained call left in Claude's sandbox, say). Otherwise it
// is a hook on each end of a turn: at the start it only remembers the kind of message, at the end it
// prints a note or nothing, and it never fails the turn it runs on.
async function followUpCommand(args) {
  const context = { cwd: process.cwd(), stateRoot: STATE_ROOT, packageEnabled: agentIdentityPackageEnabled };
  if (args.includes("--claim")) {
    try {
      const { options, positional } = parseOptions(args, { values: ["claim"] }, FOLLOW_UP_USAGE);
      if (positional.length > 0) throw new Error(FOLLOW_UP_USAGE);
      const { number, limit } = await renewClaim({ ...context, code: options.claim });
      console.log(`This session follows up on pull request ${number}.${limit}`);
    } catch (error) {
      if (error.code === RECORD_UNWRITABLE) {
        console.error(`${error.message}. Run this command again on its own, outside the sandbox.`);
        process.exitCode = 2;
      } else {
        console.error(`Refused: ${error.message}`);
        process.exitCode = 1;
      }
    }
    return;
  }
  if (args[0] === `--${REFRESH_ACCOUNTS}`) return refreshAccountNames(context).catch(() => {});
  let output = null;
  try {
    const harness = harnessArg(args);
    if (!harness || !hasHarnessProvider(harness)) return;
    const { turnEndContext } = getHarnessProvider(harness).adapters;
    output = await followUpHookOutput({ ...context, turn: args[args.indexOf("--turn") + 1], turnEndContext, input: readHookStdin(), refreshAccounts: refreshAccountsInBackground });
  } catch {
    // Nothing here may block or delay the turn it runs on.
  }
  // A host read past its limit would keep this process, and the turn, waiting.
  process.stdout.write(output ? `${output}\n` : "", () => process.exit(0));
}

// The text the hook prints, or null. `turn` is "start" or "end", and `turnEndContext` is the harness's
// adapter.
export async function followUpHookOutput({ turn, turnEndContext, input, cwd, ...options }) {
  const event = turnEndContext.readHookInput(input);
  if (turn === "start") recordTurnStart({ ...options, ...event });
  if (turn !== "end") return null;
  const context = await followUpNote({ ...options, ...event, cwd: event.cwd ?? cwd });
  return context && turnEndContext.hookOutput({ context });
}

function refreshAccountsInBackground(cwd) {
  const cli = path.join(appRoot, "scripts", "cli", "main.mjs");
  const child = spawn(process.execPath, [cli, "delivery", "follow-up", `--${REFRESH_ACCOUNTS}`], { cwd, detached: true, stdio: "ignore" });
  // A failed start arrives as an event, such as when the checkout is gone. The next turn tries again.
  child.on("error", () => {});
  child.unref();
}

const PR_OPEN_USAGE = "Usage: roborepo delivery pr-open [--title <title>] [--body-file <file>] [--base <branch>] [--json]";

// Opens a draft pull request for a branch already pushed with `git push -u`. Exits 1 for a refusal.
async function prOpenCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["title", "body-file", "base"], flags: ["json"] }, PR_OPEN_USAGE);
    if (positional.length > 0 || options.title?.trim() === "") throw new Error(PR_OPEN_USAGE);
    const body = options["body-file"] ? readBodyFile(options["body-file"]) : null;
    const report = await openPullRequest(process.cwd(), { title: options.title ?? null, body, base: options.base ?? null });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(formatPullRequestOpened(report));
    else console.error(report.reason);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const MOVE_EDITS_USAGE = "Usage: roborepo delivery move-edits --to <worktree> [--json] -- <path>…";

// Moves uncommitted edits to the named paths into another linked worktree. A failed apply keeps the
// stash entry and names it. Exits 1 for a refusal or a failed apply.
async function moveEditsCommand(args) {
  const separator = args.indexOf("--");
  const head = separator === -1 ? args : args.slice(0, separator);
  const json = head.includes("--json");
  try {
    const { options, positional } = parseOptions(head, { values: ["to"], flags: ["json"] }, MOVE_EDITS_USAGE);
    if (separator === -1 || positional.length > 0 || !options.to) throw new Error(MOVE_EDITS_USAGE);
    // The move stashes in the shared Git folder, then writes the target worktree and its index.
    const blockedWrites = async (extraPaths) => stoppedBySandbox("move-edits", args, { git: { common: true, index: true }, extraPaths });
    const report = await moveEdits(process.cwd(), { to: options.to, paths: args.slice(separator + 1), blockedWrites });
    if (report.status === "sandbox-blocked") return;
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(formatMoveEdits(report));
    else console.error(formatMoveEdits(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const COMMIT_USAGE = "Usage: roborepo delivery commit --message-file <file> [--json] -- <path>...";

// Commits exactly the named paths. The message comes from a file because an approval hook refuses
// quoted text; like a PR body, it is read only from a temp folder or the scratch folder. Exits 1 for a
// refusal or error.
async function commitCommand(args) {
  const separator = args.indexOf("--");
  const head = separator === -1 ? args : args.slice(0, separator);
  const paths = separator === -1 ? [] : args.slice(separator + 1);
  const json = head.includes("--json");
  try {
    const { options, positional } = parseOptions(head, { values: ["message-file"], flags: ["json"] }, COMMIT_USAGE);
    if (positional.length > 0 || !options["message-file"] || paths.length === 0) throw new Error(COMMIT_USAGE);
    if (stoppedBySandbox("commit", args, { git: { index: true } })) return;
    const message = readGuardedFile(options["message-file"], { roots: bodyRoots(), label: "Commit message file", location: "a system temp directory or the scratch folder" });
    const report = await commitPaths(process.cwd(), { message, paths, isSecret: isDeniedSecret });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(formatCommit(report));
    else console.error(formatCommit(report));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

const WORKTREE_USAGE = "Usage: roborepo delivery worktree <branch> [<remote>] [--json]";

// Prints one report for every outcome, refusals included, and exits 1 for a refusal or error.
async function worktreeCommand(args) {
  const json = args.includes("--json");
  const rest = args.filter((arg) => arg !== "--json");
  try {
    if (rest.length < 1 || rest.length > 2 || rest.some((arg) => arg.startsWith("-"))) throw new Error(WORKTREE_USAGE);
    if (stoppedBySandbox("worktree", args, { remote: rest[1] ?? "origin", git: { worktrees: true }, folder: true })) return;
    const report = await createDeliveryWorktree(process.cwd(), rest[0], {
      remote: rest[1] ?? "origin", stateRoot: STATE_ROOT,
      sweep: ({ baseRef }) => sweepOtherWorktrees({ cwd: process.cwd(), stateRoot: STATE_ROOT, baseRef, budgetMs: NEW_WORKTREE_SWEEP_MS }),
    });
    const others = report.otherWorktrees;
    if (!json && others) console.log(formatOtherWorktrees(others));
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(`${formatWorktreeCreated(report)}\nNext: open a new session in ${report.path} and edit there; a session rooted in another folder may not be allowed to write it.`);
    else console.error(`Refused: ${report.reason}`);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(error.message);
    process.exitCode = 1;
  }
}

export async function deliveryCommand(argv) {
  const [operation, value, ...extra] = argv;
  if (operation === "update-main") return updateMainCommand(argv.slice(1));
  if (operation === "post-merge") return postMergeCommand(argv.slice(1));
  if (operation === "wrap-up") return wrapUpCommand(argv.slice(1));
  if (operation === "ci") return ciCommand(argv.slice(1));
  if (operation === "next") return nextCommand(argv.slice(1));
  if (operation === "review-threads") return reviewThreadsCommand(argv.slice(1));
  if (operation === "follow-up") return followUpCommand(argv.slice(1));
  if (operation === "worktree") return worktreeCommand(argv.slice(1));
  if (operation === "pr-open") return prOpenCommand(argv.slice(1));
  if (operation === "move-edits") return moveEditsCommand(argv.slice(1));
  if (operation === "commit") return commitCommand(argv.slice(1));
  try {
    const valid = extra.length === 0 && (
      (operation === "fetch" && typeof value === "string")
      || (operation === "pr-body" && typeof value === "string")
      || (operation === "pr-ready" && value === undefined)
      || (operation === "retry-ci" && /^[1-9][0-9]*$/.test(value || "") && Number.isSafeInteger(Number(value)))
      || (operation === "request-review" && value === undefined)
    );
    if (!valid) throw new Error("Usage: roborepo delivery ci [--wait] [--all] [--timeout <seconds>] [--json] | commit --message-file <file> [--json] -- <path>... | fetch <remote> | post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json] | move-edits --to <worktree> [--json] -- <path>… | next [--remote <name>] [--base <branch>] [--branch <name>] [--title <title>] [--body-file <file>] [--timeout <seconds>] [--retry-run <run-id>] [--base-result <check>=<fails|passes>]... [--reset-fixes] [--resolved] [--stacked] [--json] | pr-body <body-file> | pr-open [--title <title>] [--body-file <file>] [--base <branch>] [--json] | pr-ready | retry-ci <run-id> | request-review | review-threads (list [--json] | reply <thread-id> --body-file <file> | resolve <thread-id>) | update-main [<remote>] [--base <branch>] [--json] | worktree <branch> [<remote>] [--json] | wrap-up [--branch <name> [--closed] | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]");
    if (operation === "request-review") {
      // Every outcome, a rate limit or refusal included, exits 0: a review that could not start
      // does not make delivery fail.
      for (const line of await requestReviews(process.cwd())) console.log(line);
      return;
    }
    if (operation === "fetch" && stoppedBySandbox("fetch", [value], { remote: value, git: {} })) return;
    const body = operation === "pr-body" ? readBodyFile(value) : value;
    const message = operation === "fetch"
      ? await fetchTrackingRefs(process.cwd(), value)
      : await updatePullRequest(process.cwd(), operation, body);
    console.log(message);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
