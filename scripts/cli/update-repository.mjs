// The repo whose merged permission changes `roborepo update` may apply without a prompt.
//
// The push guard lets an update apply permission files that differ from the last update only when
// they match the default branch of the repo the applied-policy record names (hook-snapshot.mjs). The
// guard checks before the shell call starts, so a command earlier in the same call could point origin
// somewhere else (`git remote set-url … && roborepo update`). Update therefore checks again here, as
// it runs, and stops when origin names another repo than the record. Changing the record takes
// `--accept-repo`, which the push guard always asks about.
import { appRoot, STATE_ROOT } from "./roots.mjs";
import { originRepository } from "../../modules/forge/policy-evidence.mjs";
import { recordedRepository, setRecordedRepository } from "./hook-snapshot.mjs";

const describe = (repository) => repository ?? "no hosted repo";

// Decides, before the update runs, whether it may. Returns { ok, message } and, for a run that goes
// ahead, `afterSuccess()`, which records the accepted repo and returns the line to print, or null.
export function checkUpdateRepository({ accept = false, stateRoot = STATE_ROOT, root = appRoot } = {}) {
  const origin = originRepository(root);
  const record = recordedRepository(stateRoot);
  if (accept) {
    return {
      ok: true,
      afterSuccess() {
        setRecordedRepository(stateRoot, origin);
        const before = record.recorded ? describe(record.repository) : "nothing";
        return `Merged permission changes now install without a prompt from: ${describe(origin)} (was: ${before}).`;
      },
    };
  }
  if (!record.recorded) {
    // The first record takes origin's repo (writeHookSnapshot); say which.
    return { ok: true, afterSuccess: () => `Merged permission changes install without a prompt from: ${describe(recordedRepository(stateRoot).repository ?? origin)}.` };
  }
  if (record.repository === origin) return { ok: true, afterSuccess: () => null };
  return {
    ok: false,
    message: `roborepo update: origin names ${describe(origin)}, but RoboRepo installs merged permission changes without a prompt only from ${describe(record.repository)}. Nothing was updated. To trust ${describe(origin)} instead, run \`roborepo update --accept-repo\`; it asks first.`,
  };
}
