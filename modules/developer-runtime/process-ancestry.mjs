import { defaultRunCommand } from "./command-exec.mjs";

const PS_TIMEOUT_MS = 2000;
const MAX_DEPTH = 64;

// This process and every process above it. A command an agent session runs descends from that
// session, and the session itself can listen on local ports from the checkout it works in (the
// Claude Code CLI does). Worktree cleanup and server stopping skip these PIDs, so they never count
// the caller as a dev server or signal it. Where `ps` is unavailable the set holds only `pid`.
export async function callerProcessIds({ pid = process.pid, runCommand = defaultRunCommand } = {}) {
  const ids = new Set();
  let current = pid;
  while (Number.isInteger(current) && current > 1 && !ids.has(current) && ids.size < MAX_DEPTH) {
    ids.add(current);
    try {
      const result = await runCommand("ps", ["-o", "ppid=", "-p", String(current)], { timeoutMs: PS_TIMEOUT_MS });
      current = Number.parseInt(String(result.stdout ?? result).trim(), 10);
    } catch {
      break;
    }
  }
  return ids;
}
