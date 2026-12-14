// `roborepo delivery post-merge`: runs the commands a repo lists in its tracked
// `.roborepo/post-merge.json` from the primary checkout after one of its pull requests merges. The file is read from a commit (the fetched `<remote>/<base>`), never from a working tree, so
// what runs is what was reviewed and merged.
//
//   { "schemaVersion": 1, "commands": [{ "name": "Re-apply RoboRepo", "argv": ["roborepo", "update"] }] }
//
// Each command is an argv array run without a shell, in order. A command that fails is reported and
// the next one still runs: a repo lists only commands that are safe to repeat and independent.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runGitProcess } from "../repositories/git-exec.mjs";
import { defaultForge, git, proveMerge, Report, reportLines, resolveTarget, revParse, short } from "./merged-change.mjs";
import { fetchTrackingRefs } from "./operations.mjs";
import { primaryCheckout } from "./update-main.mjs";

export const POST_MERGE_FILE = ".roborepo/post-merge.json";
export const POST_MERGE_STEPS = Object.freeze(["base", "target", "merge-evidence", "landing", "ci", "post-merge"]);
const TAIL_LINES = 10;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// Proves that `branch` or `plan` merged into `<remote>/<base>`, then runs the commands. It never moves
// the base: the push guard compares the permission files on disk before this command starts, so the
// merged files must already be there. `roborepo delivery update-main` brings them in as its own,
// earlier command, and this one refuses while the local base is behind. `deps` replaces the Git host
// in tests and receives each command as it starts.
export async function postMerge({ cwd = process.cwd(), branch = null, plan = null, remote = "origin", base: requestedBase = null, deps = {} } = {}) {
  if (Boolean(branch) === Boolean(plan)) throw new Error("Pass --branch or --plan, one of them");
  const { forge: findForge = defaultForge, onCommandStart = () => {} } = deps;
  const report = new Report({ stepNames: POST_MERGE_STEPS, mode: plan ? "plan" : "branch" });
  const primary = await primaryCheckout(cwd);
  report.primary = primary;
  await fetchTrackingRefs(primary, remote);
  const { target, base } = await resolveTarget({
    cwd, primary, branch, plan, remote, requestedBase,
    planStates: { accepted: ["review", "completed"], otherwise: "post-merge commands run once its pull request has merged" },
  });
  report.target = target.public;

  const upstreamRef = `refs/remotes/${remote}/${base}`;
  const upstreamTip = await revParse(primary, upstreamRef);
  const localTip = await revParse(primary, `refs/heads/${base}`);
  if (!upstreamTip) {
    report.add("base", "refused", `${remote} has no branch ${base}`);
    return report.finish();
  }
  if (!localTip || (await git(primary, ["merge-base", "--is-ancestor", upstreamTip, localTip])).code !== 0) {
    report.add("base", "refused", `local ${base} at ${short(localTip)} does not hold ${remote}/${base} at ${short(upstreamTip)}; run roborepo delivery update-main ${remote} --base ${base}, then rerun`, { localTip, upstreamTip });
    return report.finish();
  }
  report.add("base", "ok", `local ${base} holds ${remote}/${base} at ${short(upstreamTip)}`, { localTip, upstreamTip });

  if (target.refusal) {
    report.add("target", "refused", target.refusal, target.evidence);
    return report.finish();
  }
  report.add("target", "ok", target.summary);

  const forge = await findForge({ primary, remote });
  const tip = target.branch ? await revParse(primary, `refs/heads/${target.branch}`) : null;
  const { proven } = await proveMerge({ report, primary, forge, target, base, baseRef: upstreamRef, tip });
  if (!proven) return report.finish();

  const ran = await runDeclaredCommands({ primary, remote, base, upstreamRef, upstreamTip, onCommandStart });
  report.add("post-merge", ran.status, ran.summary, ran.evidence);
  return report.finish();
}

// The commands are read from the upstream base commit the merge was proven against, and run only while
// the primary checkout has the base checked out at that same commit: a local base with unpushed commits
// could otherwise run something nobody merged. Uncommitted edits to tracked files refuse the run for
// the same reason; untracked files are not checked. The shared Git runner hides edits inside
// submodules, so a checkout with any submodule (or whose index cannot be read) is refused outright.
async function runDeclaredCommands({ primary, remote, base, upstreamRef, upstreamTip, onCommandStart }) {
  const declared = await readPostMergeCommands(primary, upstreamTip);
  const { commands } = declared;
  if (declared.errors.length) return { status: "failed", summary: `${POST_MERGE_FILE} is invalid or unreadable, so no command ran: ${declared.errors.join("; ")}`, evidence: { errors: declared.errors } };
  if (!commands.length) return { status: "skipped", summary: declared.found ? `${POST_MERGE_FILE} lists no commands` : `the repo has no ${POST_MERGE_FILE}`, evidence: {} };
  // Read again here: another session can move either branch while the Git host is asked for the proof.
  const upstreamNow = await revParse(primary, upstreamRef);
  if (upstreamNow !== upstreamTip) {
    return { status: "refused", summary: `not run: ${remote}/${base} moved from ${short(upstreamTip)} to ${short(upstreamNow)} during this run; run roborepo delivery update-main ${remote} --base ${base}, then rerun`, evidence: { commands } };
  }
  const localTip = await revParse(primary, `refs/heads/${base}`);
  if (localTip !== upstreamTip) {
    return { status: "refused", summary: `not run: local ${base} is at ${short(localTip)}, not ${remote}/${base} at ${short(upstreamTip)}, so the primary checkout's files are not the merged ${base}; push or reset the extra commits, then rerun`, evidence: { commands } };
  }
  // update-main moves the base without touching files when the primary checkout has another branch
  // out, so its files are that branch's, not the merged base's.
  if ((await git(primary, ["symbolic-ref", "--quiet", "HEAD"])).stdout?.trim() !== `refs/heads/${base}`) {
    return { status: "refused", summary: `not run: the primary checkout ${primary} does not have ${base} checked out, so its files are not the merged ${base}; switch it to ${base}, then rerun`, evidence: { commands } };
  }
  // A submodule is a `.gitmodules` file or a gitlink (mode 160000) in the index, which can exist
  // without that file.
  const index = await git(primary, ["ls-files", "--stage", "-z"]);
  if (fs.existsSync(path.join(primary, ".gitmodules")) || !index.ok || index.stdout.split("\0").some((entry) => entry.startsWith("160000 "))) {
    return { status: "refused", summary: `not run: the primary checkout ${primary} has submodules, or its index could not be read, so uncommitted edits inside them cannot be ruled out; run the commands by hand once it is clean`, evidence: { commands } };
  }
  // Staged and unstaged edits to tracked files, compared with the commit checked out.
  const changed = await git(primary, ["diff", "--name-only", "HEAD"]);
  const dirty = changed.ok ? (changed.stdout ?? "").split("\n").map((line) => line.trim()).filter(Boolean) : null;
  if (!dirty || dirty.length) {
    const detail = dirty ? `has uncommitted edits to ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? `, and ${dirty.length - 5} more` : ""}` : "could not be checked for uncommitted edits";
    return { status: "refused", summary: `not run: the primary checkout ${primary} ${detail}, so its files are not the merged ${base}; commit or discard them, then rerun`, evidence: { commands, dirty } };
  }
  const results = await runPostMergeCommands(primary, commands, { onStart: onCommandStart });
  const failed = results.filter((result) => !result.ok);
  return failed.length
    ? { status: "failed", summary: `${failed.length} of ${results.length} command${results.length === 1 ? "" : "s"} failed: ${failed.map((result) => `${result.name} (${result.error ?? `exit ${result.exitCode}`})`).join(", ")}`, evidence: { results } }
    : { status: "ok", summary: `ran ${results.map((result) => result.name).join(", ")}`, evidence: { results } };
}

export function formatPostMerge(report) {
  return [...reportLines(report), report.safeToArchive
    ? "→ Post-merge commands are done; settle the post-merge checks next"
    : "→ Post-merge commands are not done: settle the ✗ lines above, then rerun"].join("\n");
}

// The problems in a parsed file; empty means valid.
export function validatePostMergeFile(data) {
  if (!isObject(data)) return ["the file must hold a JSON object"];
  const errors = [];
  for (const key of Object.keys(data)) if (!["schemaVersion", "commands"].includes(key)) errors.push(`unknown key ${JSON.stringify(key)}`);
  if (data.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!Array.isArray(data.commands)) return [...errors, "commands must be an array"];
  data.commands.forEach((command, index) => {
    const label = `commands[${index}]`;
    if (!isObject(command)) { errors.push(`${label} must be an object`); return; }
    for (const key of Object.keys(command)) if (!["name", "argv"].includes(key)) errors.push(`${label} has an unknown key ${JSON.stringify(key)}`);
    if (typeof command.name !== "string" || !command.name.trim()) errors.push(`${label}.name must be a non-empty string`);
    if (!Array.isArray(command.argv) || command.argv.length === 0 || !command.argv.every((arg) => typeof arg === "string") || !command.argv[0]) {
      errors.push(`${label}.argv must be a non-empty array of strings`);
    }
  });
  return errors;
}

// `{ found, commands, errors }` for the file at `ref`. A file the commit does not list is `found: false`
// with no commands; an invalid or unreadable one has `errors` and no commands.
export async function readPostMergeCommands(cwd, ref) {
  const shown = await runGitProcess(cwd, ["show", `${ref}:${POST_MERGE_FILE}`]);
  if (!shown.ok) {
    const listed = await runGitProcess(cwd, ["ls-tree", "--full-tree", "--name-only", ref, "--", POST_MERGE_FILE]);
    if (listed.ok && !listed.stdout.trim()) return { found: false, commands: [], errors: [] };
    return { found: true, commands: [], errors: [shown.stderr.trim() || "the file could not be read"] };
  }
  let data;
  try {
    data = JSON.parse(shown.stdout);
  } catch (error) {
    return { found: true, commands: [], errors: [`not valid JSON: ${error.message}`] };
  }
  const errors = validatePostMergeFile(data);
  return { found: true, commands: errors.length ? [] : data.commands.map(({ name, argv }) => ({ name, argv })), errors };
}

function lastLines(text) {
  return text.split("\n").map((line) => line.trimEnd()).filter(Boolean).slice(-TAIL_LINES);
}

function runOne(cwd, argv, timeoutMs, graceMs) {
  return new Promise((resolve) => {
    let output = "";
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve({ code: null, error: error.message, output });
      return;
    }
    let settled = false;
    let timedOut = false;
    let exited = null;
    const timers = [];
    const finish = (result) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(result);
    };
    // A command that ignores SIGTERM gets SIGKILL after a grace period, and a descendant holding the
    // output pipes open cannot hold the run: after a second grace period the run moves on.
    timers.push(setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      timers.push(setTimeout(() => {
        child.kill("SIGKILL");
        timers.push(setTimeout(() => finish(exited
          ? { code: exited.code, timedOut, error: `exited ${exited.code ?? `on ${exited.signal}`} but a process it started still held its output open after ${Math.round(timeoutMs / 1000)}s`, output }
          : { code: null, timedOut, error: `did not finish within ${Math.round(timeoutMs / 1000)}s and did not stop after SIGKILL`, output }), graceMs));
      }, graceMs));
    }, timeoutMs));
    const collect = (chunk) => { output = (output + chunk).slice(-64 * 1024); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("exit", (code, signal) => { exited = { code, signal }; });
    child.on("error", (error) => finish({ code: null, error: error.message, output }));
    // A command stopped for running too long fails whatever its exit code: one that exits 0 when it
    // gets SIGTERM did not finish its work.
    child.on("close", (code, signal) => finish({
      code,
      timedOut,
      error: timedOut ? `did not finish within ${Math.round(timeoutMs / 1000)}s${signal ? ` and was stopped by ${signal}` : ""}` : signal ? `stopped by ${signal}` : null,
      output,
    }));
  });
}

// Runs each command in order from `cwd`. `onStart(command)` is called before each one runs, so the
// caller can print it first. Each result is `{ name, argv, ok, exitCode, error, tail }`, where
// `tail` is the last lines of the command's combined output.
export async function runPostMergeCommands(cwd, commands, { onStart = () => {}, timeoutMs = COMMAND_TIMEOUT_MS, graceMs = KILL_GRACE_MS } = {}) {
  const results = [];
  for (const command of commands) {
    onStart(command);
    const run = await runOne(cwd, command.argv, timeoutMs, graceMs);
    results.push({ name: command.name, argv: command.argv, ok: run.code === 0 && !run.timedOut, exitCode: run.code, error: run.error, tail: lastLines(run.output) });
  }
  return results;
}
