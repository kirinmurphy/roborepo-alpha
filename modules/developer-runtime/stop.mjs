// Stop the dev servers one checkout is running. `roborepo delivery wrap-up` uses this once a merged
// pull request's work has landed and its worktree only serves stale code: directly for a quick
// change, and through `stopPlanServers` for a closed plan. `roborepo plans stop-servers` and the
// Home worktree actions use it too.
//
// A "server" is a process listening on a TCP port whose working directory's Git top level IS the
// checkout. This is the same working-directory attribution Runtime uses (listeners.mjs), so what
// Home shows as running in a worktree is exactly what this stops. Three near-misses stay excluded:
//   - path-prefix matching would claim `.claude/worktrees/*` nested inside a primary checkout;
//   - processes that do not listen (shells, editors, watchers) are never candidates, even though
//     their working directory is often the same worktree;
//   - the caller and its ancestors (`callerPids`). An agent session can listen on local ports from
//     the worktree it works in, and the command it runs to clean that worktree up must not stop it.
//
// Any other agent session listening from the checkout is reported in `sessions` and never signalled.
// A caller about to remove the checkout passes `forRemoval`: a session there then fails the run, and
// the servers keep running too, because the checkout stays and the session may be using them.
//
// A caller that must not remove a checkout on an incomplete look passes `requireComplete`: when a
// lookup was incomplete, or a process could not be identified, nothing is signalled.
//
// Only SIGTERM is sent. A server that survives it is reported, never killed: forcing it is the
// user's call.

import fs from "node:fs";
import path from "node:path";
import { defaultRunGit } from "../repositories/git-exec.mjs";
import { capabilityForPlatform } from "./capabilities.mjs";
import { identifyAgentSessions } from "./agent-sessions.mjs";
import { defaultRunCommand } from "./command-exec.mjs";
import {
  discoverListenerRecords,
  LISTENER_DISCOVERY_TIMEOUT_MS,
  resolvePidCwd,
} from "./listeners.mjs";
import { callerProcessIds } from "./process-ancestry.mjs";

export const STOP_WAIT_MS = 5000;
const POLL_MS = 100;
const GIT_TIMEOUT_MS = 5000;
const UNIDENTIFIED = Object.freeze({ result: "failed", error: "could not tell whether it is an agent session" });

export async function findCheckoutServers(checkoutPath, {
  platform = process.platform,
  runCommand = defaultRunCommand,
  resolveTopLevel = gitTopLevel,
  callerPids = null,
  signal = defaultSignal,
} = {}) {
  // `native` spells the path as the disk does, as a server's folder is reported.
  const checkout = fs.realpathSync.native(checkoutPath);
  const capabilities = capabilityForPlatform(platform);
  if (capabilities.discovery !== "supported") {
    return { checkout, supported: false, warnings: [capabilities.message], servers: [], sessions: [] };
  }

  // `unread` says a lookup failed or was incomplete, or one running listener's folder or checkout is
  // unknown, so the lists below do not prove that no session works here.
  let { warnings, records, unread = false } = await discoverListenerRecords({ platform, runCommand });
  const callers = new Set(callerPids ?? await callerProcessIds());
  const topLevelByCwd = new Map();
  const byPid = new Map();
  for (const { listener, cwd } of records) {
    if (callers.has(listener.pid)) continue;
    if (!cwd) {
      if (isAlive(listener.pid, signal)) {
        unread = true;
        if (!warnings.some((warning) => new RegExp(`pid ${listener.pid}\\b`).test(warning))) warnings.push(`the folder of pid ${listener.pid} could not be read`);
      }
      continue;
    }
    if (cwd !== checkout && !cwd.startsWith(checkout + path.sep)) continue;
    if (!topLevelByCwd.has(cwd)) topLevelByCwd.set(cwd, await resolveTopLevel(cwd));
    const topLevel = topLevelByCwd.get(cwd);
    if (!topLevel && isAlive(listener.pid, signal)) {
      unread = true;
      const warning = `the checkout of pid ${listener.pid} could not be read`;
      if (!warnings.includes(warning)) warnings.push(warning);
    }
    if (topLevel !== checkout) continue;
    const server = byPid.get(listener.pid) ?? { pid: listener.pid, command: listener.command, cwd, ports: [] };
    if (!server.ports.includes(listener.port)) server.ports.push(listener.port);
    byPid.set(listener.pid, server);
  }
  const listening = [...byPid.values()].sort((a, b) => a.pid - b.pid);
  const agents = await identifyAgentSessions(listening.map((item) => item.pid), { runCommand });
  const servers = [];
  const sessions = [];
  for (const item of listening) {
    item.ports.sort((a, b) => a - b);
    const agent = agents.get(item.pid);
    if (agent) sessions.push({ ...item, agent });
    else servers.push(agents.has(item.pid) ? item : { ...item, unidentified: true });
  }
  return { checkout, supported: true, ...(unread ? { unread } : {}), warnings, servers, sessions };
}

// Result per server:
//   would-stop     --dry-run; nothing was signalled
//   stopped        exited after SIGTERM
//   still-running  outlived the wait; reported, not escalated
//   gone           exited on its own before it was signalled
//   changed        the PID now has a different working directory (reused); left alone
//   failed         the signal itself was refused, e.g. EPERM for another user's process, or the
//                  process could not be identified, so it may be an agent session
//   kept           nothing was signalled: `forRemoval`, and an agent session holds the checkout, or
//                  `requireComplete`, and the look was incomplete
export async function stopCheckoutServers(checkoutPath, {
  dryRun = false,
  forRemoval = false,
  requireComplete = false,
  runCommand = defaultRunCommand,
  signal = defaultSignal,
  sleep = defaultSleep,
  waitMs = STOP_WAIT_MS,
  ...findOptions
} = {}) {
  const found = await findCheckoutServers(checkoutPath, { ...findOptions, runCommand, signal });
  const warnings = [...found.warnings];
  if (forRemoval && found.sessions.length) {
    return { ...found, warnings, dryRun, ok: false, servers: found.servers.map(({ unidentified, ...server }) => ({ ...server, result: "kept" })) };
  }
  if (requireComplete && (found.unread || found.servers.some((server) => server.unidentified))) {
    return { ...found, warnings, dryRun, ok: false, servers: found.servers.map(({ unidentified, ...server }) => ({ ...server, ...(unidentified ? UNIDENTIFIED : { result: "kept" }) })) };
  }
  if (dryRun) {
    return summarize({ ...found, warnings, dryRun, servers: found.servers.map(({ unidentified, ...server }) => ({ ...server, ...(unidentified ? UNIDENTIFIED : { result: "would-stop" }) })) });
  }

  const servers = [];
  for (const { unidentified, ...server } of found.servers) {
    // Discovery and the signal are separate moments; re-read so a PID reused in between is never hit.
    const cwd = await resolvePidCwd(server.pid, runCommand, LISTENER_DISCOVERY_TIMEOUT_MS, []);
    if (cwd !== server.cwd) {
      servers.push({ ...server, result: (await isRunning(server.pid, signal, runCommand)) ? "changed" : "gone" });
      continue;
    }
    if (unidentified) {
      servers.push({ ...server, ...UNIDENTIFIED });
      continue;
    }
    try {
      signal(server.pid, "SIGTERM");
      servers.push({ ...server, result: "signalled" });
    } catch (err) {
      servers.push({ ...server, result: err.code === "ESRCH" ? "gone" : "failed", ...(err.code === "ESRCH" ? {} : { error: err.code || err.message }) });
    }
  }

  const pending = async () => {
    const running = [];
    for (const server of servers) {
      if (server.result === "signalled" && await isRunning(server.pid, signal, runCommand)) running.push(server.pid);
    }
    return running;
  };
  let survivors = await pending();
  for (let waited = 0; waited < waitMs && survivors.length > 0; waited += POLL_MS) {
    await sleep(POLL_MS);
    survivors = await pending();
  }
  survivors = new Set(survivors);
  for (const server of servers) {
    if (server.result === "signalled") server.result = survivors.has(server.pid) ? "still-running" : "stopped";
  }
  return summarize({ ...found, warnings, dryRun, servers });
}

function summarize(result) {
  return { ...result, ok: !result.servers.some((server) => server.result === "still-running" || server.result === "failed") };
}

// A zombie — exited, but not yet reaped by a busy parent — still answers signal 0, yet it has
// already released its ports. Counting it as running would report a stopped server as a survivor.
async function isRunning(pid, signal, runCommand) {
  if (!isAlive(pid, signal)) return false;
  try {
    const result = await runCommand("ps", ["-o", "stat=", "-p", String(pid)], { timeoutMs: LISTENER_DISCOVERY_TIMEOUT_MS });
    return !String(result.stdout ?? result).trim().startsWith("Z");
  } catch {
    // `ps` exits non-zero when the PID is gone; any other failure falls back to the signal probe.
    return isAlive(pid, signal);
  }
}

// Signal 0 probes existence without delivering anything. EPERM means the process exists but
// belongs to someone else.
function isAlive(pid, signal) {
  try {
    signal(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function defaultSignal(pid, sig) {
  process.kill(pid, sig);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Null when Git names none or fails. The caller's own GIT_DIR and the like are left out of the read.
async function gitTopLevel(cwd) {
  const result = await defaultRunGit(cwd, ["rev-parse", "--show-toplevel"], { timeoutMs: GIT_TIMEOUT_MS });
  if (!result.ok) return null;
  try {
    return fs.realpathSync.native(result.stdout.trim());
  } catch {
    return null;
  }
}
