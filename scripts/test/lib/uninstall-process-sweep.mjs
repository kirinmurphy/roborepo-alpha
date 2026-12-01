// Keeps a test's real uninstall from stopping processes the test did not start.
//
// uninstall.sh stops every process whose command line contains `<checkout>/scripts/cli/main.mjs web`
// (and the install/apply entry points), where <checkout> is the checkout running the uninstall. A
// portal the user started from that same checkout matches: `bin/roborepo` launches main.mjs by its
// absolute path. A sandboxed HOME and ROBOREPO_STATE_ROOT do not narrow that match, so a test that
// runs a real uninstall would SIGTERM the user's live dev or preview portal.
//
// ROBOREPO_UNINSTALL_PROCESS_ROOT replaces <checkout> in the match. Pointing it at a path nothing
// runs from leaves the sweep with nothing to signal. A test that asserts on process stopping sets
// its own fake root instead (test-install-collisions.sh does).

import os from "node:os";
import path from "node:path";

export const NEVER_MATCHING_PROCESS_ROOT = path.join(
  os.tmpdir(),
  `roborepo-test-process-root-never-match-${process.pid}`,
);

// For a spawn that builds its env from scratch rather than inheriting process.env.
export function withIsolatedUninstallSweep(env) {
  return { ...env, ROBOREPO_UNINSTALL_PROCESS_ROOT: NEVER_MATCHING_PROCESS_ROOT };
}

// Call before the first spawn: every child that inherits process.env is then covered.
export function isolateUninstallProcessSweep() {
  process.env.ROBOREPO_UNINSTALL_PROCESS_ROOT = NEVER_MATCHING_PROCESS_ROOT;
}
