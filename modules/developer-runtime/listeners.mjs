import { defaultRunCommand } from "./command-exec.mjs";
import { LSOF_FOLDER_ENV, parseCwdFieldOutput, parseLsofFieldOutput } from "./lsof.mjs";

export const LISTENER_DISCOVERY_TIMEOUT_MS = 3000;

export async function discoverListenerRecords({
  platform = process.platform,
  runCommand = defaultRunCommand,
  timeoutMs = LISTENER_DISCOVERY_TIMEOUT_MS,
} = {}) {
  const warnings = [];
  if (platform !== "darwin") return { warnings, records: [] };

  // `unread` says the records may be missing some listeners, so an absence proves nothing.
  const unread = !await seesOtherPrograms(runCommand, timeoutMs);
  if (unread) warnings.push("listener discovery is incomplete: other programs are hidden from this command, as they are in a sandbox");
  const incomplete = unread ? { unread } : {};
  let listenerOutput;
  try {
    listenerOutput = await runCommand("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], { timeoutMs });
  } catch (err) {
    // `lsof` exits 1 and prints nothing when no process matches.
    if (err.code === 1 && !err.stdout && !err.stderr) return { warnings, records: [], ...incomplete };
    return { warnings: [`listener discovery failed: ${err.message}`], records: [], unread: true };
  }

  const cwdByPid = new Map();
  const records = [];
  for (const listener of parseLsofFieldOutput(listenerOutput.stdout ?? listenerOutput)) {
    if (!cwdByPid.has(listener.pid)) {
      cwdByPid.set(listener.pid, await resolvePidCwd(listener.pid, runCommand, timeoutMs, warnings));
    }
    records.push({ listener, cwd: cwdByPid.get(listener.pid) });
  }
  return { warnings, records, ...incomplete };
}

// In a macOS sandbox `lsof` leaves out every process started outside it and reports no error. `ps`
// cannot run there at all, so reading process 1, which always exists, tells the two apart.
async function seesOtherPrograms(runCommand, timeoutMs) {
  try {
    const result = await runCommand("ps", ["-o", "pid=", "-p", "1"], { timeoutMs });
    return String(result.stdout ?? result).trim() === "1";
  } catch {
    return false;
  }
}

// Null when the folder is unknown. A backslash means `lsof` escaped something in the name, so the text
// is not the folder's path.
// Exported for stop.mjs, which re-reads a PID's working directory immediately before signalling it.
export async function resolvePidCwd(pid, runCommand, timeoutMs, warnings) {
  try {
    const result = await runCommand("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-F", "n"], { timeoutMs, env: LSOF_FOLDER_ENV });
    const folder = parseCwdFieldOutput(result.stdout ?? result);
    return folder?.includes("\\") ? null : folder;
  } catch (err) {
    warnings.push(`cwd lookup failed for pid ${pid}: ${err.message}`);
    return null;
  }
}
