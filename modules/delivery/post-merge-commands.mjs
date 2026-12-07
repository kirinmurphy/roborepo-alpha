// Repo post-merge commands: the commands a repo lists in its tracked `.roborepo/post-merge.json`,
// which `roborepo delivery wrap-up` runs from the primary checkout after each of its pull requests
// merges. The file is read from a commit (the fetched `<remote>/<base>`), never from a working tree, so
// what runs is what was reviewed and merged.
//
//   { "schemaVersion": 1, "commands": [{ "name": "Re-apply RoboRepo", "argv": ["roborepo", "update"] }] }
//
// Each command is an argv array run without a shell, in order. A command that fails is reported and
// the next one still runs: a repo lists only commands that are safe to repeat and independent.
import { spawn } from "node:child_process";
import { runGitProcess } from "../repositories/git-exec.mjs";

export const POST_MERGE_FILE = ".roborepo/post-merge.json";
const TAIL_LINES = 10;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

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

// `{ found, commands, errors }` for the file at `ref`. A missing file is `found: false` with no
// commands; an invalid one has `errors` and no commands.
export async function readPostMergeCommands(cwd, ref) {
  const shown = await runGitProcess(cwd, ["show", `${ref}:${POST_MERGE_FILE}`]);
  if (!shown.ok) {
    const missing = await runGitProcess(cwd, ["cat-file", "-e", `${ref}:${POST_MERGE_FILE}`]);
    if (!missing.ok) return { found: false, commands: [], errors: [] };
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
    // output pipes open cannot hold the wrap-up: after a second grace period the run moves on.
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
