import { execFile } from "node:child_process";
import { LSOF_FOLDER_ENV } from "./lsof.mjs";

const TIMEOUT_MS = 5000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

// The working folder of every process this user can see, from one `lsof` call. Unlike listener
// discovery it includes processes that never open a port: shells, agents, watchers, workers.
// Returns null when the answer is unknown (no lsof, as on Windows, or the call failed), so a caller
// deciding whether a folder is in use can treat unknown as in use.
export async function processWorkingFolders({ platform = process.platform, run = runLsof } = {}) {
  if (platform === "win32") return null;
  const output = await run(["-d", "cwd", "-F", "n"]);
  if (!output) return null;
  return [...new Set(output.split(/\r?\n/).filter((line) => line.startsWith("n/")).map((line) => line.slice(1)))];
}

// Any failure, a non-zero exit included, may mean a partial listing that leaves out the process a
// caller is asking about, so only a clean exit counts.
function runLsof(args) {
  return new Promise((resolve) => {
    execFile("lsof", args, { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES, env: { ...process.env, ...LSOF_FOLDER_ENV } }, (error, stdout) => {
      resolve(error ? null : stdout || null);
    });
  });
}
