// A lock file one process at a time holds, for an operation that reads state, decides from it, and
// writes it back. The file is created exclusively and holds the owner's pid; a lock whose owner
// process is gone is taken over. Acquiring is synchronous and waits its turn up to a deadline.
import fs from "node:fs";
import path from "node:path";

const POLL_MS = 20;

// Returns the handle to pass to releaseExclusiveLock, or null when another process still holds the
// lock at the deadline.
export function acquireExclusiveLock(lockPath, waitMs) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + waitMs;
  while (true) {
    let handle = openExclusive(lockPath);
    if (handle == null && staleLock(lockPath)) handle = takeOverStaleLock(lockPath);
    if (handle != null) {
      fs.writeSync(handle, `${process.pid}\n`);
      return handle;
    }
    if (Date.now() >= deadline) return null;
    sleepSync(POLL_MS);
  }
}

export function releaseExclusiveLock(handle, lockPath) {
  fs.closeSync(handle);
  fs.rmSync(lockPath, { force: true });
}

// Recheck under an exclusive marker so two contenders cannot both remove the stale file, one of
// them deleting the lock the other has just created.
function takeOverStaleLock(lockPath) {
  const marker = `${lockPath}.recover`;
  const claim = openExclusive(marker);
  if (claim == null) return null;
  try {
    if (staleLock(lockPath)) fs.rmSync(lockPath, { force: true });
  } finally {
    fs.closeSync(claim);
    fs.rmSync(marker, { force: true });
  }
  return openExclusive(lockPath);
}

function openExclusive(file) {
  try {
    return fs.openSync(file, "wx");
  } catch (err) {
    if (err?.code === "EEXIST") return null;
    throw err;
  }
}

// Only a recorded pid with no live process is stale: an empty file may belong to a process that
// has created it and not yet written its pid.
function staleLock(file) {
  let handle;
  try {
    handle = fs.openSync(file, "r");
    const pid = Number.parseInt(fs.readFileSync(handle, "utf8"), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      if (err.code !== "ESRCH") return false;
    }
    // Compare with the inode still held open, so a lock recreated meanwhile is not removed.
    const observed = fs.fstatSync(handle);
    const current = fs.lstatSync(file);
    return observed.dev === current.dev && observed.ino === current.ino;
  } catch {
    return false;
  } finally {
    if (handle != null) fs.closeSync(handle);
  }
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms);
}
