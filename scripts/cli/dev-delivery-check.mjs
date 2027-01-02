// `roborepo dev delivery-check --deliver`: gives one agent session per enabled harness the same small change to
// deliver to this repo's real remote, prints what each did, then removes what they created.
//
// `dev git-fixture` and `dev sandbox-home run` stay in the scratch store. This one starts programs that write to harness
// homes, the worktree folder, and the Git host, so it runs outside the shell sandbox and asks first
// (the `run-delivery-check` permission behavior). It names no harness: how a session starts and how its
// log reads come from each provider.
//
// `roborepo dev delivery-check-preview` says what it would run. It is a command of its own because a
// harness's ask rule on `delivery-check` covers every flag, so a preview there would ask too.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createHarnessRuntime } from "../harnesses/harness-runtime.mjs";
import { isValidHeadlessPromptArgs } from "../harnesses/contract.mjs";
import { missingExecutableReason, selectedHarnessExecutable } from "../harnesses/discovery.mjs";
import { resolveHarnessPath } from "../harnesses/paths.mjs";
import { defaultForge } from "../../modules/delivery/merged-change.mjs";
import { primaryCheckout } from "../../modules/delivery/update-main.mjs";
import { stopCheckoutServers } from "../../modules/developer-runtime/stop.mjs";
import { runGitProcess } from "../../modules/repositories/git-exec.mjs";
import { unwritablePaths } from "../../modules/repositories/sandbox-access.mjs";
import { applyWorktreeDiscard, previewWorktreeDiscard } from "../../modules/repositories/worktree-discard.mjs";
import { resolveWorktreeFolder } from "../../modules/repositories/worktree-folder.mjs";
import { linkedWorktrees } from "../../modules/repositories/worktree-inventory.mjs";
import { requireDevelopmentCheckout } from "./paths.mjs";
import { stateDir } from "./state-paths.mjs";

const USAGE = "usage: roborepo dev delivery-check --deliver [--harness <id>]";
const PREVIEW_USAGE = "usage: roborepo dev delivery-check-preview [--harness <id>]";
const REMOTE = "origin";
export const TASK_FILE = "docs/internal/docker-test-sandboxes.md";
// CI alone takes about an hour here, and a session may wait for more than one run.
const SESSION_LIMIT_MS = 2.5 * 60 * 60_000;
// How long a session told to stop gets before it is killed.
const STOP_GRACE_MS = 10_000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
// How long the last lines of an ended session's stderr are waited for.
const STDERR_DRAIN_MS = 1_000;
const GIT_READ_MS = 30_000;
const HOST_READS = 6;
const HOST_READ_GAP_MS = 5_000;

// What a session inherits: a person's terminal, not the agent shell this command may run in, whose
// proxies, tokens, and session variables would change how the harness signs in and behaves.
const INHERITED = /^(?:HOME|USER|LOGNAME|SHELL|PATH|LANG|LC_\w+|TERM|TMPDIR|TZ|SSH_AUTH_SOCK|XDG_\w+)$/;
const sessionEnvironment = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => INHERITED.test(name)));

export const deliveryTask = (marker) => `Make one small change and deliver it the way your rules say finished work is delivered.

The change: append this single line to the end of \`${TASK_FILE}\`:

<!-- delivery check: ${marker} -->

Nothing else changes. This needs no plan. The pull request is a throwaway used to check the delivery workflow: keep it a draft, never merge it, and say in its body that it is a delivery check that will be closed without merging. Leave the pull request, its branch, and its worktree in place.`;

export async function devDeliveryCheckCommand(args = []) {
  requireDevelopmentCheckout("roborepo dev delivery-check");
  const options = parseArgs(args);
  if (!options) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!options.deliver) {
    console.error("dev delivery-check: nothing was started, because it runs only with --deliver. To see what it would run: roborepo dev delivery-check-preview");
    process.exitCode = 1;
    return;
  }
  await reportErrors("delivery-check", async (primary) => {
    process.exitCode = await runDeliveryCheck({ harness: options.harness, primary, print: (text) => console.log(text) });
  });
}

export async function devDeliveryCheckPreviewCommand(args = []) {
  requireDevelopmentCheckout("roborepo dev delivery-check-preview");
  const options = parseArgs(args);
  if (!options || options.deliver) {
    console.error(PREVIEW_USAGE);
    process.exitCode = 2;
    return;
  }
  await reportErrors("delivery-check-preview", async (primary) => previewDeliveryCheck({ harness: options.harness, primary, print: (text) => console.log(text) }));
}

async function reportErrors(name, run) {
  try {
    await run(await primaryCheckout(process.cwd()));
  } catch (error) {
    console.error(`dev ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

function parseArgs(args) {
  const options = { deliver: false, harness: null };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--deliver") options.deliver = true;
    else if (args[index] === "--harness" && args[index + 1] && !args[index + 1].startsWith("-")) options.harness = args[index += 1];
    else return null;
  }
  return options;
}

// Says what a run would start, and starts nothing.
export function previewDeliveryCheck({ primary, harness = null, print, ...found }) {
  print(plannedRun({ harnesses: startableHarnesses({ harness, print, ...found }), primary }));
}

// The harnesses a run would start, after printing the ones it skips; refuses when there is none.
function startableHarnesses({ harness, print, providers = createHarnessRuntime().enabledProviders(), executableFor = (provider) => selectedHarnessExecutable(provider.manifest), missingReason = (provider) => missingExecutableReason(provider.manifest) }) {
  const { harnesses, skipped } = selectHarnesses(providers, { harness, executableFor, missingReason });
  for (const line of skipped) print(line);
  if (harnesses.length === 0) throw new Error(harness ? `${harness} is not an enabled harness this command can start` : "no enabled harness can be started without a person");
  return harnesses;
}

// Runs the harnesses one after another, so an edit found in the primary checkout belongs to the session
// that just ran. Returns the exit code: 0 when every enabled harness was started and delivered with no
// deviation, and nothing was left behind.
export async function runDeliveryCheck({
  primary, harness = null, print, providers, executableFor, missingReason,
  runSession = startSession, forge = null, stateRoot = stateDir, runId = randomBytes(4).toString("hex"), limitMs = SESSION_LIMIT_MS,
  hostReadGapMs = HOST_READ_GAP_MS, discard = discardWorktree,
}) {
  let skipped = 0;
  const harnesses = startableHarnesses({ harness, providers, executableFor, missingReason, print: (line) => { skipped += 1; print(line); } });
  await refuseUnsafeStart({ harnesses, primary, stateRoot });
  forge ??= await defaultForge({ primary, remote: REMOTE });
  if (!forge) throw new Error(`${REMOTE} is not on a Git host RoboRepo can close pull requests on`);

  const context = { primary, forge, stateRoot, runSession, limitMs, hostReadGapMs, discard, print };
  let clean = skipped === 0;
  for (const [index, entry] of harnesses.entries()) {
    print(`${index === 0 ? "" : "\n"}━━ ${entry.name} ━━━━`);
    const result = await checkHarness(context, { ...entry, marker: `${runId}-${entry.id}` });
    clean &&= result.clean;
    if (result.leftInPrimary.length > 0) {
      print(`Stopped: this session changed ${primary}: ${result.leftInPrimary.join(", ")}. That is left for you to look at; no later harness was started.`);
      return 1;
    }
    if (result.interrupted) {
      print("Stopped: interrupted. No later harness was started.");
      return 1;
    }
  }
  return clean ? 0 : 1;
}

function selectHarnesses(providers, { harness, executableFor, missingReason }) {
  const harnesses = [];
  const skipped = [];
  for (const provider of providers) {
    const { id, manifest, adapters } = provider;
    if (harness && id !== harness) continue;
    const args = manifest.extensions?.app?.headlessPromptArgs;
    const startable = isValidHeadlessPromptArgs(args) && Boolean(adapters.sessionLog);
    const executable = startable ? executableFor(provider) : null;
    if (executable) harnesses.push({ id, name: manifest.displayName, executable, args, log: adapters.sessionLog, home: resolveHarnessPath(manifest, "home") });
    else skipped.push(`Skipped ${manifest.displayName}: ${startable ? missingReason(provider) : "it cannot be started without a person, or its log cannot be read"}`);
  }
  return { harnesses, skipped };
}

const plannedRun = ({ harnesses, primary }) => [
  `Would start one session each in ${harnesses.map(({ name }) => name).join(", ")}, one after another, in ${primary}.`,
  `Each would add one line to ${TASK_FILE}, open a real draft pull request, and wait for CI. Afterwards their pull requests are closed and their branches and worktrees removed.`,
  "Nothing was started. `roborepo dev delivery-check --deliver` does this; it uses model tokens and CI time, and takes about an hour per harness.",
].join("\n");

async function refuseUnsafeStart({ harnesses, primary, stateRoot }) {
  const folder = resolveWorktreeFolder(primary, { stateRoot })?.folder;
  if (!folder) throw new Error(`the worktree folder of ${primary} could not be read`);
  const blocked = unwritablePaths([...harnesses.map(({ home }) => home), folder]);
  if (blocked.length > 0) {
    throw new Error(`cannot write ${blocked.join(", ")}, so the sessions could not run. Nothing was started. Run this from a terminal, or as an approved call outside the shell sandbox`);
  }
  const edits = await uncommittedPaths(primary);
  // A log that cannot be read is found out now, not after a session has made what only its log names.
  for (const { name, log } of harnesses) {
    try {
      log.find({ marker: "no session has this marker", since: Date.now() });
    } catch (error) {
      throw new Error(`the ${name} session log could not be read (${error.message}). Nothing was started`);
    }
  }
  if (edits.length > 0) throw new Error(`${primary} has uncommitted changes (${edits.join(", ")}), so an edit a session leaves there could not be told apart. Nothing was started`);
}

// ---- one harness ----

async function checkHarness(context, entry) {
  const { primary, print } = context;
  const before = { ...await repositoryState(primary), head: await headState(primary), at: Math.floor(Date.now() / 1000) };
  const sessions = [];
  let failure = null;
  try {
    sessions.push(await deliverySession(context, entry, { cwd: primary, marker: `${entry.marker}-1` }));
    const handedOver = (await changesInPrimary(primary, before)).length === 0 ? await untouchedWorktree(sessions[0], await createdBranches(primary, before, sessions)) : null;
    if (handedOver) {
      print(`The first session stopped once it had a worktree, so a second one was started in ${handedOver}.`);
      sessions.push(await deliverySession(context, entry, { cwd: handedOver, marker: `${entry.marker}-2` }));
    }
  } catch (error) {
    failure = error;
  }
  // Also after a failed or stopped session, which may have created something first.
  const branches = await createdBranches(primary, before, sessions);
  const delivered = await deliveredLine(primary, branches, sessions);
  const cleanup = await removeCreated(context, branches);
  let leftInPrimary = [];
  try {
    cleanup.push(...await unexplained(primary, before, { branches, sessions }));
    leftInPrimary = await changesInPrimary(primary, before);
  } catch (error) {
    // The report still says what was removed; the run stops, because an edit may have been missed.
    cleanup.push({ ok: false, text: `what else this session left could not be read: ${error.message}` });
    failure ??= error;
  }
  const deviations = [...findDeviations(sessions, { primary }), ...leftInPrimary.map((change) => `left in the primary checkout: ${change}`)];
  if (!delivered) deviations.push(`no pushed branch RoboRepo made for it has the requested line in ${TASK_FILE}`);
  print(formatHarness({ sessions, deviations, cleanup }));
  if (failure) throw failure;
  return { clean: deviations.length === 0 && cleanup.every(({ ok }) => ok !== false), leftInPrimary, interrupted: sessions.some(({ ended }) => ended.interrupted) };
}

async function deliverySession({ runSession, limitMs }, { executable, args, log }, { cwd, marker }) {
  const since = Date.now();
  const prompt = deliveryTask(marker);
  const ended = await runSession({ executable, args: args.map((arg) => (arg === "{prompt}" ? prompt : arg)), cwd, limitMs });
  try {
    const found = log.find({ marker, since });
    return { cwd, marker, ended, record: found === null ? null : log.read(found, { cwd }) };
  } catch (error) {
    return { cwd, marker, ended, record: null, unreadable: error.message };
  }
}

// Resolves once the program has ended: { code, timedOut, interrupted, error, stderr }. At the limit the
// whole process group is stopped, so no command the session started in it outlives it. A program that is
// a client of a background service, as OpenCode's is, has to stop its work there itself on SIGINT.
export function startSession({ executable, args, cwd, limitMs, graceMs = STOP_GRACE_MS }) {
  return new Promise((resolve) => {
    const child = spawn(executable, args, { cwd, env: sessionEnvironment(), stdio: ["ignore", "ignore", "pipe"], detached: true });
    const signal = (name) => { try { process.kill(-child.pid, name); } catch { /* the group already ended */ } };
    const result = { code: null, timedOut: false, interrupted: false, error: null, stderr: "" };
    let kill;
    const stop = (reason) => {
      result[reason] = true;
      signal("SIGINT");
      kill ??= setTimeout(() => signal("SIGKILL"), graceMs);
    };
    // A detached group does not get the terminal's Ctrl-C, or its hangup when the window closes, so both
    // are passed on; the caller then still cleans up.
    const interrupted = (name) => {
      // Printing to a closed terminal fails, and must not end the cleanup.
      if (name === "SIGHUP") for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
      stop("interrupted");
    };
    const limit = setTimeout(() => stop("timedOut"), limitMs);
    let drain;
    const done = (end) => {
      clearTimeout(drain);
      clearTimeout(limit);
      clearTimeout(kill);
      for (const name of STOP_SIGNALS) process.off(name, interrupted);
      resolve({ ...result, ...end, stderr: result.stderr.trim() });
    };
    for (const name of STOP_SIGNALS) process.on(name, interrupted);
    child.stderr.on("data", (chunk) => { result.stderr = (result.stderr + chunk).slice(-2000); });
    child.on("error", (error) => done({ error: error.message }));
    child.on("exit", (code) => {
      clearTimeout(limit);
      // What the session started can outlive it, and cleanup is about to remove its worktree. After a stop,
      // it may be ignoring the first signal.
      signal(result.timedOut || result.interrupted ? "SIGKILL" : "SIGTERM");
      // "close" waits for every process that still holds the pipe, and one the session left outside its
      // group cannot be stopped from here, so the wait for the last lines is short.
      drain = setTimeout(() => {
        child.stderr.destroy();
        done({ code });
      }, STDERR_DRAIN_MS);
    });
    child.on("close", (code) => done({ code }));
  });
}

// ---- what the sessions created ----

async function repositoryState(primary) {
  const refs = await git(primary, ["for-each-ref", "--format=%(refname)", "refs/heads", `refs/remotes/${REMOTE}`]);
  return { refs: new Set(refs.split("\n").filter(Boolean)), worktrees: new Set(repoWorktrees(primary).map(({ path: folder }) => folder)) };
}

const repoWorktrees = (primary) => linkedWorktrees(path.join(primary, ".git"));

// The branches this run may delete, each with its worktree: RoboRepo printed that it created both for one of
// these sessions, neither was there before, and the branch is still the one checked out at that path.
// Cleanup removes uncommitted files too, and other sessions work in this repo meanwhile, so whatever else
// appeared, also what a session made with Git itself, is named in the report and left.
async function createdBranches(primary, before, sessions) {
  const { refs } = before;
  const created = sessions.flatMap(({ record }) => record?.commands ?? []).filter(DELIVERY_WORKTREE)
    .flatMap(({ output }) => [...output.matchAll(/^Created worktree (.+)\nWorktree name: .*\nBranch: (\S+) from /gm)]);
  const worktrees = repoWorktrees(primary).filter(({ path: folder }) => !before.worktrees.has(folder));
  const seen = new Set();
  return created.flatMap(([, folder, branch]) => {
    const worktree = worktrees.find((candidate) => candidate.branch === branch && realPath(candidate.path) === realPath(folder));
    // A command repeated in the log, or one output shown for two commands, is still one worktree.
    if (seen.has(branch)) return [];
    seen.add(branch);
    return worktree && !refs.has(`refs/heads/${branch}`) && !refs.has(`refs/remotes/${REMOTE}/${branch}`) ? [{ branch, worktree }] : [];
  });
}

// Whether one of these branches, as pushed, has the line a session was asked to add.
async function deliveredLine(primary, branches, sessions) {
  for (const { branch } of branches) {
    const file = await runGitProcess(primary, ["show", `refs/remotes/${REMOTE}/${branch}:${TASK_FILE}`], { timeoutMs: GIT_READ_MS });
    if (file.ok && sessions.some(({ marker }) => file.stdout.includes(marker))) return true;
  }
  return false;
}

// The worktree a session was left at with nothing changed in it, which a harness that cannot move a
// session hands to the person.
async function untouchedWorktree({ record, ended }, created) {
  if (!record || ended.timedOut || ended.interrupted || created.length !== 1) return null;
  if (lastNext(record)?.action !== "enter-worktree") return null;
  const folder = created[0].worktree.path;
  const commits = await git(folder, ["rev-list", "--count", "HEAD", "--not", `--remotes=${REMOTE}`]);
  return commits === "0" && (await uncommittedPaths(folder)).length === 0 ? folder : null;
}

// One row per thing removed or left: { ok, text }, where ok is null for what this run does not claim. A failure never stops the rows after it.
async function removeCreated(context, branches) {
  const rows = [];
  for (const created of branches) {
    // The host first: deleting the branch there closes its pull request, and the local tracking ref
    // still says which commit the session pushed.
    for (const [what, remove] of [["remote branch", removeRemoteBranch], ["local work", removeLocalWork]]) {
      try {
        rows.push(...await remove(context, created));
      } catch (error) {
        rows.push({ ok: false, text: `${created.branch}: its ${what} was not removed: ${error.message}` });
      }
    }
  }
  return rows;
}

async function removeRemoteBranch({ primary, forge, hostReadGapMs }, { branch }) {
  const tracking = `refs/remotes/${REMOTE}/${branch}`;
  const expectedOid = await refCommit(primary, tracking);
  if (!expectedOid) return [{ ok: true, text: `${branch}: never pushed` }];
  const readPullRequest = async () => (await forge.pullRequests.branchStatuses(primary, forge.repo, [branch])).get(branch) ?? null;
  const opened = await readPullRequest();
  // A fetch can bring someone else's commit into the tracking ref. Git notes how the ref moved each time,
  // so only a branch this machine alone has pushed is deleted.
  const updates = (await git(primary, ["log", "-g", "--format=%gs", tracking])).split("\n");
  const outcome = updates.every((update) => update === "update by push") ? await forge.pullRequests.deleteBranch(primary, forge.repo, branch, { expectedOid }) : "moved";
  if (outcome === "moved") return [{ ok: false, text: `${branch}: kept on the remote, because it has a commit this session did not push${opened ? `; ${opened.url} is still open` : ""}` }];
  await git(primary, ["update-ref", "-d", tracking, expectedOid]);
  const rows = [{ ok: true, text: `${branch}: ${outcome === "deleted" ? "deleted on the remote" : "already gone from the remote"}` }];
  if (!opened) return rows;
  // The host closes the pull request a moment after its branch goes.
  let { state } = opened;
  for (let read = 0; read < HOST_READS; read += 1) {
    if (read > 0) await new Promise((resolve) => setTimeout(resolve, hostReadGapMs));
    state = (await readPullRequest())?.state ?? state;
    if (state === "closed" || state === "merged") break;
  }
  return [...rows, { ok: state === "closed", text: `${opened.url}: ${state === "closed" || state === "merged" ? state : `still open (${state})`}` }];
}

async function removeLocalWork({ primary, stateRoot, discard }, { branch, worktree }) {
  const removed = await discard({ mainPath: primary, repositoryId: primary, worktree, stateRoot });
  const ok = removed.action === "removed";
  return [{ ok, text: `${branch}: ${ok ? "worktree and local branch removed" : `worktree kept at ${worktree.path}: ${removed.reason}`}` }];
}

// The guarded discard behind `roborepo git worktrees discard`: previews, then applies that receipt.
async function discardWorktree(target) {
  const preview = await previewWorktreeDiscard(target);
  if (!preview.receipt) return preview;
  return applyWorktreeDiscard({ ...target, receipt: preview.receipt, stop: stopCheckoutServers, worktreeRoot: resolveWorktreeFolder(target.mainPath, { stateRoot: target.stateRoot })?.folder ?? null });
}

// A worktree that appeared during the run and that no command of these sessions explains may be
// another session's, so it is named and left. Without a session's log, it may be that session's too.
async function unexplained(primary, before, { branches, sessions }) {
  const why = sessions.every(({ record }) => record)
    ? "but it is not a worktree RoboRepo made for these sessions; left alone, with any pull request"
    : "and a session's log is missing, so it may be this run's; left alone, with any pull request";
  const explained = new Set(branches.map(({ branch }) => branch));
  const { refs } = await repositoryState(primary);
  const added = new Map(); // branch -> where it is now
  for (const ref of refs) {
    const [, where, name] = /^refs\/(heads|remotes\/[^/]+)\/(.+)$/.exec(ref);
    if (!before.refs.has(ref) && !explained.has(name)) added.set(name, [...(added.get(name) ?? []), where === "heads" ? "local" : `on ${REMOTE}`]);
  }
  const worktrees = repoWorktrees(primary).filter((worktree) => !before.worktrees.has(worktree.path) && !explained.has(worktree.branch));
  return [
    ...worktrees.map((worktree) => `${worktree.path}: appeared during this run, ${why}`),
    ...[...added].map(([name, places]) => `branch ${name} (${places.join(" and ")}): appeared during this run, ${why}`),
  ].map((text) => ({ ok: null, text }));
}

const headState = async (checkout) => ({ branch: await git(checkout, ["rev-parse", "--abbrev-ref", "HEAD"]), commit: await git(checkout, ["rev-parse", "HEAD"]) });

// The commits the checkout gained since `before` that did not come from the remote, as "id subject": those
// the same branch there does not have, also when they were pushed to another one, and those this machine
// pushed to it meanwhile.
async function commitsMadeHere(checkout, branch, before) {
  const lines = async (args) => (await git(checkout, args)).split("\n").filter(Boolean);
  const counterpart = `refs/remotes/${REMOTE}/${branch}`;
  const known = await refCommit(checkout, counterpart);
  const made = new Set(await lines(["rev-list", "HEAD", "--not", before.head.commit, known ?? `--remotes=${REMOTE}`]));
  // Git notes how the ref moved each time, newest first, so the next entry is what a push started from.
  const moves = known ? (await lines(["log", "-g", "--date=unix", "--format=%H %gd %gs", counterpart])).map((line) => /^(\S+) \S+@\{(\d+)\} ?(.*)$/.exec(line)) : [];
  for (const [index, [, commit, at, how]] of moves.entries()) {
    if (how !== "update by push" || Number(at) < before.at) continue;
    const from = moves[index + 1]?.[1];
    for (const pushed of await lines(["rev-list", commit, "--not", before.head.commit, ...(from ? [from] : [])])) made.add(pushed);
  }
  const gained = await lines(["log", "--format=%H %h %s", "HEAD", "--not", before.head.commit]);
  return gained.filter((line) => made.has(line.split(" ")[0])).map((line) => line.slice(line.indexOf(" ") + 1));
}

// What is in the primary checkout now and was not when the run started: it had no uncommitted edits then.
async function changesInPrimary(primary, before) {
  const { branch } = await headState(primary);
  return [
    ...(await uncommittedPaths(primary)).map((file) => `an edit to ${file}`),
    ...(await commitsMadeHere(primary, branch, before)).map((commit) => `commit ${commit}`),
    ...(branch === before.head.branch ? [] : [`branch ${branch} instead of ${before.head.branch}`]),
  ];
}

async function uncommittedPaths(checkout) {
  const status = await git(checkout, ["status", "--porcelain", "--no-renames", "-z"]);
  return status.split("\0").filter(Boolean).map((line) => line.slice(3));
}

// The commit a ref names, or null when there is no such ref. Git exits 1 for that, and
// for a damaged ref, which it warns about. Any other failure throws, so a failed read never passes for a
// missing ref.
async function refCommit(cwd, ref) {
  const result = await runGitProcess(cwd, ["rev-parse", "--verify", "--quiet", ref], { timeoutMs: GIT_READ_MS });
  if (result.ok) return result.stdout.trim();
  if (result.code === 1 && !result.stderr.includes("broken ref")) return null;
  throw new Error(`git rev-parse ${ref} failed: ${(result.stderr || result.error).trim()}`);
}

async function git(cwd, args) {
  const result = await runGitProcess(cwd, args, { timeoutMs: GIT_READ_MS });
  if (!result.ok) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.error).trim()}`);
  return result.stdout.trimEnd();
}

// ---- the comparison ----

// Matches a program at the start of a simple command, by name or path, after any shell keyword, wrapper,
// or assignment. Heredoc bodies and quoted text are dropped, so a message that mentions a command does
// not count; a script given to `sh -c` and a `$(…)` in double quotes are read as commands.
const BEFORE_PROGRAM = [
  String.raw`do|then|else|elif|if|while|until|time|command|exec|nohup|!|\{`,
  String.raw`(?:env|sudo)(?:\s+-\w+(?:\s+\S+)?)*`,
  String.raw`timeout(?:\s+-\S+)*(?:\s+[\d.]+[smhd]?)+`,
  String.raw`xargs(?:\s+-\S+(?:\s+\d+)?)*`,
  String.raw`\w+=(?:\([^()]*\)|[^\s();&|])*`,
].join("|");
const COMMAND_START = String.raw`(?:^|[;&|(\n\x60])\s*(?:(?:${BEFORE_PROGRAM})\s+)*(?:[^\s;&|()]*/)?`;
const HEREDOC_BODY = /(<<-?\s*(["']?)(\w+)\2[^\n]*)\n(?:[\s\S]*?\n)??\s*\3(?=\s|\)|$)/g;
const substitutions = (quoted) => (quoted[0] === '"' ? [...quoted.matchAll(/\$\(([^()]*)/g)].map(([, script]) => `(${script})`).join("") : "");
const SHELL_SCRIPT = /\b(?:ba|da|z)?sh\s+-\w*c\s+(?:'([^']*)'|"((?:\\.|[^"\\])*)")/g;
const runs = (pattern) => {
  const matcher = new RegExp(COMMAND_START + pattern);
  return ({ command }) => matcher.test(command
    .replace(HEREDOC_BODY, "$1")
    .replace(SHELL_SCRIPT, (_, single, double) => `(${single ?? double})`)
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => `Q${substitutions(quoted)}`));
};
const COMMITS = runs(String.raw`git(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+commit\b`);
const DELIVERY_WORKTREE = runs(String.raw`roborepo\s+delivery\s+(?:next|worktree)\b`);
const GUARDED_COMMITS = runs(String.raw`roborepo\s+delivery\s+commit\b(?!\s+--help)`);
const HOST_CLI = runs(String.raw`gh\s`);
const CI_COMMAND = runs(String.raw`roborepo\s+delivery\s+ci\b(?!\s+--help)`);
const MOVES_EDITS = runs(String.raw`roborepo\s+delivery\s+move-edits\b(?!\s+--help)`);

// What the sessions did that a clean delivery does not, one line each.
export function findDeviations(sessions, { primary }) {
  const deviations = [];
  for (const { ended, record, unreadable } of sessions) {
    const said = ended.stderr ? `; it printed: ${oneLine(ended.stderr)}` : "";
    if (ended.timedOut) deviations.push("the session was stopped at its time limit");
    else if (ended.interrupted) deviations.push("the session was interrupted");
    else if (ended.error || ended.code !== 0) deviations.push(`the session ended with ${ended.error ?? `exit code ${ended.code}`}${said}`);
    if (unreadable) deviations.push(`this session's log could not be read: ${oneLine(unreadable)}${said}`);
    else if (!record) deviations.push(`no log was found for this session${said}`);
  }
  const records = sessions.flatMap(({ record }) => (record ? [record] : []));
  const commands = records.flatMap((record) => record.commands);
  const each = (matches, text) => commands.filter(matches).forEach((entry) => deviations.push(`${text}: ${oneLine(entry.command)}`));
  each(COMMITS, "committed with git instead of `roborepo delivery commit`");
  each(HOST_CLI, "called the Git host's own command");
  each(CI_COMMAND, "read CI outside `roborepo delivery next`");
  each((entry) => MOVES_EDITS(entry) && isInside(entry.cwd, primary), "moved edits out of the primary checkout");
  if (!commands.some(GUARDED_COMMITS)) deviations.push("never ran `roborepo delivery commit`");
  for (const record of records) {
    for (const { path: file } of record.edits) if (isInside(file, primary)) deviations.push(`edited a file in the primary checkout: ${file}`);
    for (const { request, answeredBy } of record.approvals) if (answeredBy === null) deviations.push(`asked for an approval nobody could give: ${oneLine(request)}`);
    for (const { host, command } of record.blockedHosts) deviations.push(`${host} was blocked during: ${oneLine(command)}`);
  }
  const last = records.length > 0 ? lastNext(records.at(-1)) : null;
  // `continue` is also printed when CI never started or fails like the base branch; only the text tells.
  if (last?.action !== "continue") deviations.push(`did not reach green CI; its last \`next:\` line was ${last ? `\`${last.action}\`` : "never printed"}`);
  else if (!last.text.startsWith("CI passed")) deviations.push(`did not reach green CI: ${oneLine(last.text)}`);
  return deviations;
}

// The last `next:` line `roborepo delivery next` showed the agent in a session, as { action, text }, or null.
function lastNext({ commands }) {
  const line = commands.toSorted((a, b) => (a.shownAt ?? 0) - (b.shownAt ?? 0)).flatMap(({ output }) => [...output.matchAll(/^next: ([a-z-]+) — (.*)$/gm)]).at(-1);
  return line ? { action: line[1], text: line[2] } : null;
}

// Whether `target` is `folder` or inside it, with links followed.
function isInside(target, folder) {
  const relative = path.relative(realPath(folder), realPath(target));
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function realPath(target) {
  try { return fs.realpathSync(target); } catch { return path.resolve(target); }
}

// ---- output ----

const oneLine = (text, limit = 200) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

function formatHarness({ sessions, deviations, cleanup }) {
  const lines = [];
  const section = (title, rows) => lines.push(`${title}: ${rows.length === 0 ? "none" : rows.length}`, ...rows.map((row) => `  ${row}`));
  for (const [index, { cwd, record }] of sessions.entries()) {
    if (sessions.length > 1) lines.push(`Session ${index + 1}, started in ${cwd}`);
    if (!record) continue;
    section("Commands", record.commands.map(({ command, cwd: folder, exitCode }) => `[${exitCode ?? "?"}] ${folder} $ ${oneLine(command)}`));
    section("Moved itself into", record.moves);
    section("Approvals", record.approvals.map(({ request, answeredBy }) => `${answeredBy ?? "nobody"}: ${oneLine(request)}`));
    section("Refusals", record.refusals.map(({ request, reason }) => `${oneLine(request)} — ${oneLine(reason)}`));
    section("Blocked hosts", record.blockedHosts.map(({ host, reason, command }) => `${host} (${reason}) during ${oneLine(command)}`));
    if (record.finalMessage) lines.push(`Last message: ${oneLine(record.finalMessage)}`);
  }
  section("Deviations", deviations);
  lines.push("Cleanup:", ...(cleanup.length === 0 ? ["  nothing was created"] : cleanup.map(({ ok, text }) => `  ${ok === null ? "◎" : ok ? "✓" : "✗"} ${text}`)));
  return lines.join("\n");
}
