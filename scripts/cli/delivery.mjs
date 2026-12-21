import { createDeliveryWorktree, fetchTrackingRefs, updatePullRequest } from "../../modules/delivery/operations.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getHarnessProvider, hasHarnessProvider } from "../harnesses/registry.mjs";
import { agentIdentityPackageEnabled } from "./agent-identity-package.mjs";
import { isDeniedSecret, readBodyFile, readGuardedFile, scratchRoots } from "./guarded-file.mjs";
import { harnessArg, readHookStdin } from "./hook-command-input.mjs";
import { STATE_ROOT, appRoot } from "./roots.mjs";
import { followUpNote, refreshAccountNames, renewClaim } from "../../modules/delivery/follow-up.mjs";
import { ciExitCode, ciReport, formatCiReport } from "../../modules/delivery/ci-status.mjs";
import { requestReviews } from "../../modules/delivery/review-requests.mjs";
import { formatReviewThreads, reviewThreadsReport } from "../../modules/delivery/review-threads.mjs";
import { formatUpdateMain, updateMain } from "../../modules/delivery/update-main.mjs";
import { formatPostMerge, postMerge } from "../../modules/delivery/post-merge-commands.mjs";
import { formatWrapUp, wrapUp } from "../../modules/delivery/wrap-up.mjs";
import { commitPaths, formatCommit } from "../../modules/delivery/commit.mjs";
import { resolveWorktreeFolder } from "../../modules/repositories/worktree-folder.mjs";
import { formatSandboxBlock, sandboxBlockJson, sandboxPreflight } from "./sandbox-preflight.mjs";

// What each Git-writing delivery command writes and which remote it contacts, checked before it
// changes anything. Returns true, after printing the block, when a sandbox would stop the command.
function stoppedBySandbox(operation, args, { remote = null, git, folder = false }) {
  const cwd = process.cwd();
  const paths = folder ? [resolveWorktreeFolder(cwd, { stateRoot: STATE_ROOT })?.folder].filter(Boolean) : [];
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

const WRAP_UP_USAGE = "Usage: roborepo delivery wrap-up [--branch <name> | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]";

// Prints one report. Exits 1 when any step refused or failed.
async function wrapUpCommand(args) {
  const json = args.includes("--json");
  try {
    const { options, positional } = parseOptions(args, { values: ["branch", "plan", "remote", "base"], flags: ["json", "dry-run"] }, WRAP_UP_USAGE);
    if (positional.length > 0 || (options.branch && options.plan)) throw new Error(WRAP_UP_USAGE);
    if (!options["dry-run"] && stoppedBySandbox("wrap-up", args, { remote: options.remote ?? "origin", git: { worktrees: true, common: true }, folder: true })) return;
    const report = await wrapUp({
      cwd: process.cwd(),
      branch: options.branch ?? null,
      plan: options.plan ?? null,
      remote: options.remote ?? "origin",
      base: options.base ?? null,
      dryRun: Boolean(options["dry-run"]),
    });
    console.log(json ? JSON.stringify(report, null, 2) : formatWrapUp(report));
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
      wait: Boolean(options.wait), all: Boolean(options.all), stateRoot: STATE_ROOT,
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

const REVIEW_THREADS_USAGE = "Usage: roborepo delivery review-threads list [--json]";

// Prints the comments an agent may read, and only a count and links for the rest. Exits 1 for a
// refusal or error.
async function reviewThreadsCommand(args) {
  const json = args.includes("--json");
  const rest = args.filter((arg) => arg !== "--json");
  try {
    if (rest.join(" ") !== "list") throw new Error(REVIEW_THREADS_USAGE);
    const report = await reviewThreadsReport(process.cwd(), { stateRoot: STATE_ROOT, packageEnabled: agentIdentityPackageEnabled });
    console.log(json ? JSON.stringify(report, null, 2) : formatReviewThreads(report));
  } catch (error) {
    if (json) console.log(JSON.stringify({ ok: false, status: "error", reason: error.message }, null, 2));
    else console.error(`Refused: ${error.message}`);
    process.exitCode = 1;
  }
}

const FOLLOW_UP_USAGE = "Usage: roborepo delivery follow-up (--harness <id> | --claim <code>)";
const REFRESH_ACCOUNTS = "refresh-accounts";

// With `--claim`, renews a follow-up's claim and exits 1 when the pull request is taken. Otherwise it
// is a prompt hook: it prints a note or nothing, and never fails the message it runs on.
async function followUpCommand(args) {
  const context = { cwd: process.cwd(), stateRoot: STATE_ROOT, packageEnabled: agentIdentityPackageEnabled };
  if (args.includes("--claim")) {
    try {
      const { options, positional } = parseOptions(args, { values: ["claim"] }, FOLLOW_UP_USAGE);
      if (positional.length > 0) throw new Error(FOLLOW_UP_USAGE);
      const { number, limit } = await renewClaim({ ...context, code: options.claim });
      console.log(`This session follows up on pull request ${number}.${limit}`);
    } catch (error) {
      console.error(`Refused: ${error.message}`);
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === `--${REFRESH_ACCOUNTS}`) return refreshAccountNames(context).catch(() => {});
  let output = null;
  try {
    const harness = harnessArg(args);
    if (!harness || !hasHarnessProvider(harness)) return;
    const { promptContext } = getHarnessProvider(harness).adapters;
    output = await followUpHookOutput({ ...context, promptContext, input: readHookStdin(), refreshAccounts: refreshAccountsInBackground });
  } catch {
    // Nothing here may block or delay the message it rides on.
  }
  // A host read past its limit would keep this process, and the message, waiting.
  process.stdout.write(output ? `${output}\n` : "", () => process.exit(0));
}

// The text the hook prints for one message, or null. `promptContext` is the harness's adapter.
export async function followUpHookOutput({ promptContext, input, cwd, ...options }) {
  const message = promptContext.readHookInput(input);
  const context = await followUpNote({ ...options, ...message, cwd: message.cwd ?? cwd });
  return context && promptContext.hookOutput({ context });
}

function refreshAccountsInBackground(cwd) {
  const cli = path.join(appRoot, "scripts", "cli", "main.mjs");
  const child = spawn(process.execPath, [cli, "delivery", "follow-up", `--${REFRESH_ACCOUNTS}`], { cwd, detached: true, stdio: "ignore" });
  // A failed start arrives as an event, such as when the checkout is gone. The next message tries again.
  child.on("error", () => {});
  child.unref();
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
    const message = readGuardedFile(options["message-file"], { roots: messageRoots(), label: "Commit message file", location: "a system temp directory or the scratch folder" });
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

// The same roots a PR body may come from.
function messageRoots() {
  const roots = ["/tmp", "/var/tmp", ...(process.platform === "darwin" ? ["/var/folders"] : [])];
  return [...new Set([...roots.filter((root) => fs.existsSync(root)).map((root) => fs.realpathSync(root)), ...scratchRoots()])];
}

const WORKTREE_USAGE = "Usage: roborepo delivery worktree <branch> [<remote>] [--json]";

// Prints one report for every outcome, refusals included, and exits 1 for a refusal or error.
async function worktreeCommand(args) {
  const json = args.includes("--json");
  const rest = args.filter((arg) => arg !== "--json");
  try {
    if (rest.length < 1 || rest.length > 2 || rest.some((arg) => arg.startsWith("-"))) throw new Error(WORKTREE_USAGE);
    if (stoppedBySandbox("worktree", args, { remote: rest[1] ?? "origin", git: { worktrees: true }, folder: true })) return;
    const report = await createDeliveryWorktree(process.cwd(), rest[0], { remote: rest[1] ?? "origin", stateRoot: STATE_ROOT });
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (report.ok) console.log(`Created worktree ${report.path}\nWorktree name: ${report.name}\nBranch: ${report.branch} from ${report.startPoint}, no upstream\nNext: open a new session in ${report.path} and edit there; a session rooted in another folder may not be allowed to write it.`);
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
  if (operation === "review-threads") return reviewThreadsCommand(argv.slice(1));
  if (operation === "follow-up") return followUpCommand(argv.slice(1));
  if (operation === "worktree") return worktreeCommand(argv.slice(1));
  if (operation === "commit") return commitCommand(argv.slice(1));
  try {
    const valid = extra.length === 0 && (
      (operation === "fetch" && typeof value === "string")
      || (operation === "pr-body" && typeof value === "string")
      || (operation === "pr-ready" && value === undefined)
      || (operation === "retry-ci" && /^[1-9][0-9]*$/.test(value || "") && Number.isSafeInteger(Number(value)))
      || (operation === "request-review" && value === undefined)
    );
    if (!valid) throw new Error("Usage: roborepo delivery ci [--wait] [--all] [--timeout <seconds>] [--json] | commit --message-file <file> [--json] -- <path>... | fetch <remote> | post-merge (--plan <id> | --branch <name>) [--remote <name>] [--base <branch>] [--json] | pr-body <body-file> | pr-ready | retry-ci <run-id> | request-review | review-threads list [--json] | update-main [<remote>] [--base <branch>] [--json] | worktree <branch> [<remote>] [--json] | wrap-up [--branch <name> | --plan <id>] [--remote <name>] [--base <branch>] [--dry-run] [--json]");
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
