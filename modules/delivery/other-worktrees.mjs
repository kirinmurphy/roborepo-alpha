import { isAppManagedWorktreePath } from "../repositories/worktree-spare.mjs";
import { CLEANUP_RUNNING, cleanupWorktrees, keptPhrase } from "../../scripts/cli/worktree-cleanup.mjs";

// The sweep of a repo's other worktrees that delivery commands run beside their own work, and the
// "Other worktrees" row they print. It leaves local branches without a worktree alone: only
// `roborepo git worktrees cleanup --apply` and the post-merge hook delete those.

// How long the sweep before a new worktree may keep starting landing proofs and removals. A whole
// sweep takes 10 seconds or more in a repo with many worktrees.
export const NEW_WORKTREE_SWEEP_MS = 3000;

const INDENT = "\n    ";

// Returns `{ status, summary, rows }` for every outcome, an error included: the command it runs beside
// must go on. `status` is "ok" or "skipped". `exclude` is the path of a worktree the caller reports itself.
export async function sweepOtherWorktrees({ exclude = null, apply = true, ...options }) {
  try {
    const rows = (await cleanupWorktrees({ ...options, apply, detachedBranches: false })).filter((row) => row.action && (!exclude || row.path !== exclude));
    const stopped = rows.find((row) => row.action === "skipped" || row.reason === CLEANUP_RUNNING);
    if (stopped) return skipped(stopped.reason);
    return { status: "ok", summary: describeSweep(rows, { apply }), rows };
  } catch (error) { return skipped(error.message); }
}

function skipped(reason) {
  return { status: "skipped", summary: `not checked: ${reason}`, rows: [] };
}

function holdsWork(row) {
  return row.unmergedCommits > 0 || row.hasLocalFiles || ["active", "review"].includes(row.plan?.lifecycle);
}

function describeSweep(rows, { apply }) {
  // A dry run keeps every row; `eligible` marks the ones it would have removed.
  const gone = (row) => apply ? row.action === "removed" : row.action === "kept" && row.eligible;
  const verb = (word) => apply ? `${word}${word.endsWith("e") ? "d" : "ed"}` : `would ${word}`;
  const worktrees = rows.filter((row) => !row.kind);
  const removed = worktrees.filter(gone);
  const cleared = rows.filter((row) => row.kind === "registration" && gone(row));
  const folders = rows.filter((row) => row.kind === "folder" && gone(row));
  const failed = rows.filter((row) => row.action === "failed");
  const notChecked = rows.filter((row) => row.action === "not-checked");
  const needFolder = worktrees.filter((row) => row.action === "kept" && row.needsFolder);
  const kept = rows.filter((row) => row.action === "kept" && !gone(row) && !row.needsFolder);
  const appMade = kept.filter((row) => !row.kind && !row.nextStep && isAppManagedWorktreePath(row.path));
  const inProgress = kept.filter((row) => !row.kind && !row.nextStep && row.state === "not landed" && holdsWork(row) && !appMade.includes(row));
  const listed = kept.filter((row) => !appMade.includes(row) && !inProgress.includes(row));

  const names = (list) => list.map((row) => row.name).join(", ");
  const parts = [
    removed.length && `${verb("remove")} ${names(removed)}`,
    needFolder.length && `would remove ${names(needFolder)}`,
    cleared.length && `${verb("clear")} the registration of ${names(cleared)}, whose folder is gone`,
    folders.length && `${verb("delete")} ${folders.length} empty folder${folders.length === 1 ? "" : "s"}`,
    kept.length && `kept ${kept.length}`,
    failed.length && `${failed.length} failed`,
    notChecked.length && `${notChecked.length} not checked (time limit)`,
  ].filter(Boolean);
  if (!parts.length) return "nothing to clean up";

  const lines = [
    ...needFolder.length ? ["to turn removal on, confirm this repo's worktree folder on Home"] : [],
    ...removed.filter((row) => row.leftoverPaths?.length).map((row) => `${row.name}: removed, but still in its folder: ${row.leftoverPaths.join(", ")}`),
    ...cleared.filter((row) => row.unmergedCommits).map((row) => `${row.name}: branch ${row.branch} kept, ${keptPhrase(row)}`),
    ...failed.map((row) => `${row.name}: ${row.reason}`),
    ...listed.map((row) => `${row.name}: ${keptPhrase(row)}`),
    ...inProgress.length ? [`${inProgress.length} with work that has not landed: ${names(inProgress)}`] : [],
    ...appMade.length ? [`${appMade.length} the desktop app made, left to the app`] : [],
    ...notChecked.length ? ["run roborepo git worktrees cleanup to check them all"] : [],
  ];
  return `${parts.join("; ")}${lines.length ? ` —${INDENT}${lines.join(INDENT)}` : ""}`;
}
