import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { findRetentionStore, LANDING_PROOF_TIMES_STORE_ID, measureFileSet } from "../retention/index.mjs";

// When each worktree's landing proof last ran, one file per repo, so a sweep with a time limit can
// start with the worktrees it has not checked for longest. The times order work and prove nothing:
// a missing or unreadable file only means every worktree counts as never checked.

// `{ <worktree name>: <epoch ms> }`
export function readProofTimes(stateRoot, mainPath) {
  try {
    const times = JSON.parse(fs.readFileSync(proofTimesFile(stateRoot, mainPath), "utf8"));
    return Object.fromEntries(Object.entries(times).filter(([, at]) => Number.isFinite(at)));
  } catch { return {}; }
}

// Callers hold the repo's cleanup lock. Failing to write never fails the sweep.
export function writeProofTimes(stateRoot, mainPath, times) {
  const file = proofTimesFile(stateRoot, mainPath);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const isNew = !fs.existsSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(times));
    fs.renameSync(temporary, file);
    const store = findRetentionStore(stateRoot, LANDING_PROOF_TIMES_STORE_ID);
    if (isNew) for (const old of measureFileSet({ dirPath: store.target, policy: store.policy }).files) fs.rmSync(old, { force: true });
  } catch {
    try { fs.rmSync(temporary, { force: true }); } catch { /* Nothing was written. */ }
  }
}

function proofTimesFile(stateRoot, mainPath) {
  const key = createHash("sha256").update(mainPath).digest("hex").slice(0, 16);
  return path.join(findRetentionStore(stateRoot, LANDING_PROOF_TIMES_STORE_ID).target, `${key}.json`);
}
