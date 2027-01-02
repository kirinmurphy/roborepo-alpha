#!/usr/bin/env node
// stop.mjs: which listeners belong to a checkout, and what stopping them reports. Every external
// effect is injected — `lsof`, the Git top-level lookup, signals, and sleep — so the assertions
// hold on Linux and macOS runners alike. plan-suite-commands-check.mjs covers real processes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findCheckoutServers, stopCheckoutServers } from "../../modules/developer-runtime/stop.mjs";
import { callerProcessIds } from "../../modules/developer-runtime/process-ancestry.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-runtime-stop-")));
isolateGitConfig(tmp);
const primary = path.join(tmp, "primary");
const nested = path.join(primary, ".claude", "worktrees", "nested");
const worktree = path.join(tmp, "worktrees", "feature");
const sub = path.join(worktree, "apps", "web");
for (const dir of [nested, sub]) fs.mkdirSync(dir, { recursive: true });

// The Git top level of each directory: a subdirectory belongs to its worktree, while the nested
// worktree is its own checkout even though its path sits inside the primary.
function resolveTopLevel(cwd) {
  if (cwd.startsWith(nested)) return nested;
  if (cwd.startsWith(worktree)) return worktree;
  if (cwd.startsWith(primary)) return primary;
  return null;
}

const SELF = 999;
// The agent session that ran this command: an ancestor of SELF that listens from the worktree.
const AGENT = 998;
const listeners = [
  { pid: 101, command: "node", ports: [3001, 3000, 3000], cwd: worktree },
  { pid: 102, command: "vite", ports: [5173], cwd: sub },
  { pid: 201, command: "node", ports: [4317], cwd: primary },
  { pid: 202, command: "node", ports: [4318], cwd: nested },
  { pid: 203, command: "python3", ports: [8000], cwd: null },
  { pid: SELF, command: "node", ports: [9000], cwd: worktree },
  { pid: AGENT, command: "claude", ports: [57091, 57092], cwd: worktree },
];

// `cwdAtSignal` answers the re-read stop.mjs makes just before signalling; discovery always sees
// the listener's original working directory.
// `hidden` is a sandbox that hides every process outside it.
// `stat` is the `ps` state per PID; "Z" marks an exited process its parent has not reaped.
function fakeLsof({ cwdAtSignal = {}, stat = {}, extra = [], psError = null, hidden = false } = {}) {
  const all = [...listeners, ...extra];
  const calls = [];
  const lookups = new Map();
  const runCommand = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (command === "ps" && args[1] === "pid=") {
      if (hidden) throw new Error("ps: Operation not permitted");
      return { stdout: "    1\n" };
    }
    if (command === "ps" && args[1] === "stat=") return { stdout: `${stat[Number(args.at(-1))] || "S"}\n` };
    if (command === "ps") {
      if (psError) throw psError;
      const field = args[1] === "pid=,comm=" ? "comm" : "args";
      const rows = args.at(-1).split(",").map(Number).map((pid) => all.find((item) => item.pid === pid)).filter(Boolean);
      return { stdout: rows.map((item) => `${String(item.pid).padStart(6)} ${item[field] ?? item.comm ?? item.command}`).join("\n") };
    }
    assert.equal(command, "lsof");
    if (args.includes("-iTCP")) {
      return { stdout: all.flatMap((item) => [`p${item.pid}`, `c${item.command}`, ...item.ports.map((port) => `n127.0.0.1:${port}`)]).join("\n") };
    }
    const pid = Number(args[args.indexOf("-p") + 1]);
    lookups.set(pid, (lookups.get(pid) || 0) + 1);
    const cwd = lookups.get(pid) > 1 && pid in cwdAtSignal ? cwdAtSignal[pid] : all.find((item) => item.pid === pid)?.cwd;
    if (!cwd) throw new Error(`no such process ${pid}`);
    return { stdout: `p${pid}\nfcwd\nn${cwd}\n` };
  };
  return { runCommand, calls };
}

// `alive` holds running PIDs; SIGTERM removes one unless it is stubborn. `errors` maps a PID to the
// error code its SIGTERM raises.
function fakeSignals({ alive, stubborn = [], errors = {} }) {
  const sent = [];
  const signal = (pid, sig) => {
    if (sig === 0) {
      if (!alive.has(pid)) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      return;
    }
    sent.push([pid, sig]);
    if (errors[pid]) throw Object.assign(new Error(errors[pid]), { code: errors[pid] });
    if (!stubborn.includes(pid)) alive.delete(pid);
  };
  return { signal, sent };
}

const base = { platform: "darwin", resolveTopLevel, callerPids: [SELF, AGENT], sleep: async () => {}, waitMs: 300 };

// ── Selection ───────────────────────────────────────────────────────────────────────────────────
{
  const { runCommand } = fakeLsof();
  const found = await findCheckoutServers(worktree, { ...base, runCommand });
  assert.equal(found.supported, true);
  assert.equal(found.checkout, worktree);
  assert.deepEqual(found.servers, [
    { pid: 101, command: "node", cwd: worktree, ports: [3000, 3001] },
    { pid: 102, command: "vite", cwd: sub, ports: [5173] },
  ], "the worktree and its subdirectories are selected; the primary, a nested worktree, an unknown cwd, this process, and the agent session that started it are not");

  const primaryFound = await findCheckoutServers(primary, { ...base, runCommand });
  assert.deepEqual(primaryFound.servers.map((server) => server.pid), [201],
    "a worktree nested inside the primary checkout is not the primary's");
}

// ── A listener whose folder could not be read ───────────────────────────────────────────────────
{
  const { runCommand } = fakeLsof();
  const running = await findCheckoutServers(worktree, { ...base, runCommand, signal: fakeSignals({ alive: new Set([203]) }).signal });
  assert.equal(running.unread, true, "a running listener with an unknown folder may be a session in this checkout");
  assert.deepEqual(running.servers.map((server) => server.pid), [101, 102], "the others are still found");
  const exited = await findCheckoutServers(worktree, { ...base, runCommand, signal: fakeSignals({ alive: new Set() }).signal });
  assert.equal(exited.unread, undefined, "one that exited meanwhile holds nothing");
  const stopped = await stopCheckoutServers(worktree, { ...base, runCommand, dryRun: true, signal: fakeSignals({ alive: new Set([203]) }).signal });
  assert.equal(stopped.unread, true, "stopping reports it too");
  // `lsof` answers, but names no folder.
  const silent = async (command, args) => (command === "ps" || args.includes("-iTCP") ? runCommand(command, args) : { stdout: "" });
  const unnamed = await findCheckoutServers(worktree, { ...base, runCommand: silent, signal: fakeSignals({ alive: new Set([203]) }).signal });
  assert.equal(unnamed.unread, true);
  assert.deepEqual(unnamed.warnings, ["the folder of pid 203 could not be read"], "the reason names the process");
}

// ── A folder whose name `lsof` may escape ───────────────────────────────────────────────────────
{
  const accented = path.join(tmp, "worktrees", "prüf");
  fs.mkdirSync(accented);
  // Like the real `lsof`, prints non-ASCII characters only when asked for a UTF-8 locale.
  const escaping = (honorsLocale) => {
    const { runCommand } = fakeLsof({ extra: [{ pid: 301, command: "claude", ports: [57100], cwd: accented }] });
    return async (command, args, options = {}) => {
      const result = await runCommand(command, args);
      const readable = honorsLocale && /UTF-8/.test(options.env?.LC_ALL ?? "");
      return command === "lsof" && !readable ? { stdout: result.stdout.replaceAll("ü", "\\xc3\\xbc") } : result;
    };
  };
  const options = { ...base, resolveTopLevel: (cwd) => (cwd === accented ? accented : resolveTopLevel(cwd)), signal: fakeSignals({ alive: new Set([301]) }).signal };
  const found = await findCheckoutServers(accented, { ...options, runCommand: escaping(true) });
  assert.deepEqual([found.sessions.map(({ pid }) => pid), found.unread], [[301], undefined], "a session in a folder with an accented name is found");
  const unreadable = await findCheckoutServers(accented, { ...options, runCommand: escaping(false) });
  assert.equal(unreadable.unread, true, "a folder that stays escaped is unknown, never somewhere else");
  assert.ok(unreadable.warnings.includes("the folder of pid 301 could not be read"), "the reason names the process");
}

// ── Nothing is listening: `lsof` exits 1 and prints nothing ─────────────────────────────────────
{
  const failing = (error, { hidden = false } = {}) => async (command, args) => {
    if (command === "ps") return fakeLsof({ hidden }).runCommand(command, args);
    throw Object.assign(new Error("Command failed: lsof"), { stdout: "", stderr: "", ...error });
  };
  const none = await findCheckoutServers(worktree, { ...base, runCommand: failing({ code: 1 }) });
  assert.deepEqual([none.unread, none.warnings, none.servers, none.sessions], [undefined, [], [], []], "an empty list is an answer");
  for (const error of [{ code: 1, stderr: "lsof: WARNING: can't stat()" }, { code: "ENOENT" }, { code: null, killed: true }]) {
    const failed = await findCheckoutServers(worktree, { ...base, runCommand: failing(error) });
    assert.equal(failed.unread, true, JSON.stringify(error));
    assert.match(failed.warnings[0], /^listener discovery failed: /);
  }

  // A sandbox hides other programs and `lsof` says nothing about it, so its list proves nothing,
  // whether it is empty or holds only what the sandbox itself started.
  const blind = await findCheckoutServers(worktree, { ...base, runCommand: failing({ code: 1 }, { hidden: true }) });
  assert.equal(blind.unread, true, "an empty list from inside a sandbox is not an answer");
  assert.match(blind.warnings[0], /other programs are hidden/);
  const partial = await stopCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ hidden: true }).runCommand, signal: fakeSignals({ alive: new Set([101, 102]) }).signal, dryRun: true });
  assert.equal(partial.unread, true);
  assert.deepEqual(partial.servers.map((server) => server.pid), [101, 102], "what it can see is still listed");
}

// ── A caller that needs a complete look stops nothing without one ───────────────────────────────
{
  const options = { ...base, requireComplete: true, forRemoval: true };
  const blinded = fakeSignals({ alive: new Set([101, 102, 203]) });
  let result = await stopCheckoutServers(worktree, { ...options, runCommand: fakeLsof().runCommand, signal: blinded.signal });
  assert.deepEqual([result.ok, result.unread, result.servers.map((server) => server.result)], [false, true, ["kept", "kept"]]);
  const unnamed = fakeSignals({ alive: new Set([101, 102]) });
  result = await stopCheckoutServers(worktree, { ...options, runCommand: fakeLsof({ psError: new Error("ps unavailable") }).runCommand, signal: unnamed.signal });
  assert.deepEqual([result.ok, result.servers.map((server) => server.result)], [false, ["failed", "failed"]]);
  assert.deepEqual([...blinded.sent, ...unnamed.sent], [], "neither an unseen session nor an unidentified one loses its servers");
  const complete = fakeSignals({ alive: new Set([101, 102]) });
  result = await stopCheckoutServers(worktree, { ...options, runCommand: fakeLsof().runCommand, signal: complete.signal });
  assert.deepEqual([result.ok, result.servers.map((server) => server.result)], [true, ["stopped", "stopped"]]);
}

// ── A listener inside the checkout whose Git top level cannot be read ───────────────────────────
{
  const { signal } = fakeSignals({ alive: new Set([101, 102]) });
  const failing = (cwd) => (cwd === sub ? null : resolveTopLevel(cwd));
  const found = await findCheckoutServers(worktree, { ...base, resolveTopLevel: failing, runCommand: fakeLsof().runCommand, signal });
  assert.equal(found.unread, true, "it may be a session in this checkout");
  assert.ok(found.warnings.includes("the checkout of pid 102 could not be read"), "the reason names the process");
  assert.deepEqual(found.servers.map((server) => server.pid), [101]);

  // A folder outside the checkout cannot belong to it, whatever Git says there.
  const outside = await findCheckoutServers(nested, { ...base, resolveTopLevel: (cwd) => (cwd === nested ? nested : null), runCommand: fakeLsof().runCommand, signal });
  assert.deepEqual([outside.unread, outside.servers.map((server) => server.pid)], [undefined, [202]]);

  // Real Git, with the caller's own repository settings pointing somewhere else.
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(tmp, "no-such-git-dir");
  try {
    const { resolveTopLevel: _fake, ...realGit } = base;
    const real = await findCheckoutServers(repo, { ...realGit, runCommand: fakeLsof({ extra: [{ pid: 401, command: "node", ports: [7100], cwd: repo }] }).runCommand, signal });
    assert.deepEqual([real.unread, real.servers.map((server) => server.pid)], [undefined, [401]]);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
}

// ── Callers: this process and its ancestors, read from `ps` ─────────────────────────────────────
{
  const parents = { 999: 998, 998: 500, 500: 1 };
  const runCommand = async (command, args) => {
    assert.equal(command, "ps");
    return { stdout: ` ${parents[Number(args.at(-1))]}\n` };
  };
  assert.deepEqual([...await callerProcessIds({ pid: SELF, runCommand })], [999, 998, 500], "the chain stops before launchd/init");
  const failing = async () => { throw new Error("ps unavailable"); };
  assert.deepEqual([...await callerProcessIds({ pid: SELF, runCommand: failing })], [999], "without ps only the process itself is a caller");
  const looping = async () => ({ stdout: "999\n" });
  assert.deepEqual([...await callerProcessIds({ pid: SELF, runCommand: looping })], [999], "a cycle ends the walk");
}

// ── Dry run signals nothing ─────────────────────────────────────────────────────────────────────
{
  const { runCommand } = fakeLsof();
  const { signal, sent } = fakeSignals({ alive: new Set([101, 102]) });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand, signal, dryRun: true });
  assert.deepEqual(result.servers.map((server) => server.result), ["would-stop", "would-stop"]);
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.deepEqual(sent, [], "a dry run sends no signal");
}

// ── Stopped, and a survivor that is reported rather than killed ─────────────────────────────────
{
  const { runCommand } = fakeLsof();
  const { signal, sent } = fakeSignals({ alive: new Set([101, 102]), stubborn: [102] });
  let sleeps = 0;
  const result = await stopCheckoutServers(worktree, { ...base, runCommand, signal, sleep: async () => { sleeps += 1; } });
  assert.deepEqual(result.servers.map((server) => [server.pid, server.result]), [[101, "stopped"], [102, "still-running"]]);
  assert.equal(result.ok, false, "a survivor fails the run");
  assert.deepEqual(sent, [[101, "SIGTERM"], [102, "SIGTERM"]], "only SIGTERM is ever sent");
  assert.equal(sleeps, 3, "the wait is bounded by waitMs");
}

// ── A zombie has exited, even though signal 0 still finds it ────────────────────────────────────
{
  const { runCommand } = fakeLsof({ stat: { 102: "Z" } });
  const { signal } = fakeSignals({ alive: new Set([101, 102]), stubborn: [102] });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand, signal });
  assert.deepEqual(result.servers.map((server) => [server.pid, server.result]), [[101, "stopped"], [102, "stopped"]],
    "an unreaped child that exited is stopped, not a survivor");
  assert.equal(result.ok, true);
}

// ── A reused PID is left alone ──────────────────────────────────────────────────────────────────
{
  const { runCommand } = fakeLsof({ cwdAtSignal: { 101: "/somewhere/else" } });
  const { signal, sent } = fakeSignals({ alive: new Set([101, 102]) });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand, signal });
  assert.deepEqual(result.servers.map((server) => [server.pid, server.result]), [[101, "changed"], [102, "stopped"]]);
  assert.deepEqual(sent, [[102, "SIGTERM"]], "a PID whose working directory changed is never signalled");
  assert.equal(result.ok, true);
}

// ── Gone before the signal, and a refused signal ────────────────────────────────────────────────
{
  const { runCommand } = fakeLsof({ cwdAtSignal: { 102: null } });
  const { signal } = fakeSignals({ alive: new Set([101]), errors: { 101: "EPERM" } });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand, signal });
  assert.deepEqual(result.servers.map((server) => [server.pid, server.result, server.error]), [[101, "failed", "EPERM"], [102, "gone", undefined]]);
  assert.equal(result.ok, false, "a refused signal fails the run");

  const raced = fakeSignals({ alive: new Set([101, 102]), errors: { 101: "ESRCH" } });
  const racedResult = await stopCheckoutServers(worktree, { ...base, runCommand: fakeLsof().runCommand, signal: raced.signal });
  assert.equal(racedResult.servers[0].result, "gone", "ESRCH on the signal means it already exited");
  assert.equal(racedResult.ok, true);
}

// ── Another agent session is never signalled ────────────────────────────────────────────────────
{
  const desktop = "/Users/dev/Library/Application Support/Claude/claude-code/2.1.0/claude.app/Contents/MacOS/claude";
  const session = { pid: 301, command: "claude", comm: desktop, args: `${desktop} --args-from-env`, ports: [61345, 61339], cwd: worktree };
  const found = await findCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ extra: [session] }).runCommand });
  assert.deepEqual(found.servers.map((server) => server.pid), [101, 102], "a session is not a server");
  assert.deepEqual(found.sessions, [{ pid: 301, command: "claude", cwd: worktree, ports: [61339, 61345], agent: "Claude Code" }]);

  // Before a removal, a session holding the checkout leaves everything in it running.
  for (const dryRun of [false, true]) {
    const { signal, sent } = fakeSignals({ alive: new Set([101, 102, 301]) });
    const result = await stopCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ extra: [session] }).runCommand, signal, dryRun, forRemoval: true });
    assert.equal(result.ok, false, "the checkout cannot be removed under the session");
    assert.deepEqual(sent, []);
    assert.deepEqual(result.servers.map((server) => server.result), ["kept", "kept"]);
    assert.deepEqual(result.sessions.map((item) => item.pid), [301]);
  }

  // Asked only to stop servers, it stops those and spares the session.
  const { signal, sent } = fakeSignals({ alive: new Set([101, 102, 301]) });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ extra: [session] }).runCommand, signal });
  assert.equal(result.ok, true);
  assert.deepEqual(sent.map(([pid]) => pid), [101, 102]);

  // How each harness can look to `ps`, and commands that only mention one.
  const agentOf = async (process) => (await findCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ extra: [{ pid: 302, command: "node", ports: [7000], cwd: worktree, ...process }] }).runCommand }))
    .sessions.find((item) => item.pid === 302)?.agent ?? null;
  assert.equal(await agentOf({ comm: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex" }), "Codex");
  assert.equal(await agentOf({ comm: "/Users/dev/Library/Application Support/ai.opencode.desktop/cli/2.5.1-arm64/opencode-cli" }), "OpenCode");
  assert.equal(await agentOf({ comm: "node", args: "claude" }), "Claude Code", "a CLI on Node that renamed itself");
  assert.equal(await agentOf({ comm: "/opt/homebrew/bin/node", args: "/opt/homebrew/bin/node --no-warnings /opt/homebrew/bin/codex exec" }), "Codex", "a CLI script Node runs");
  assert.equal(await agentOf({ comm: "node", args: "node server.js --home /Users/dev/.claude/claude" }), null, "an argument is not the program");
  assert.equal(await agentOf({ comm: "/Users/dev/cursor-app/node_modules/.bin/vite" }), null, "a folder is not the program");
}

// ── A process that cannot be identified is left alone ───────────────────────────────────────────
{
  const { signal, sent } = fakeSignals({ alive: new Set([101, 102]) });
  const result = await stopCheckoutServers(worktree, { ...base, runCommand: fakeLsof({ psError: new Error("ps unavailable") }).runCommand, signal });
  assert.deepEqual(sent, [], "it could be an agent session");
  assert.equal(result.ok, false);
  assert.deepEqual(result.servers.map((server) => server.result), ["failed", "failed"]);
  assert.match(result.servers[0].error, /could not tell whether it is an agent session/);
}

// ── A checkout named in another letter case is the same folder ──────────────────────────────────
{
  const typed = path.join(tmp, "Worktrees", "feature");
  if (fs.existsSync(typed)) { // Only on a disk that ignores letter case.
    const { runCommand } = fakeLsof();
    const { signal, sent } = fakeSignals({ alive: new Set([101, 102]) });
    await stopCheckoutServers(typed, { ...base, runCommand, signal });
    assert.deepEqual(sent.map(([pid]) => pid), [101, 102]);
  }
}

// ── Unsupported platforms run nothing ───────────────────────────────────────────────────────────
{
  const { runCommand, calls } = fakeLsof();
  const result = await stopCheckoutServers(worktree, { ...base, platform: "linux", runCommand, signal: () => assert.fail("must not signal") });
  assert.equal(result.supported, false);
  assert.match(result.warnings[0], /not yet supported on Linux/);
  assert.deepEqual(result.servers, []);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [], "no lsof call on an unsupported platform");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("developer-runtime stop: ok");
