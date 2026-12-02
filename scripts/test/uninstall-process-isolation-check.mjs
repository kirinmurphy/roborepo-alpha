#!/usr/bin/env node
// Every test file that runs a real uninstall must isolate its process sweep.
//
// uninstall.sh stops every process started from its own checkout, and a sandboxed HOME does not
// narrow that: a test that runs it from the developer's checkout stops the portal they have open
// from that same checkout. lib/uninstall-process-sweep.mjs explains the mechanism. This check fails
// when a test file reaches uninstall without the helper, or (in a shell test) without both
// ROBOREPO_UNINSTALL_PROCESS_ROOT and ROBOREPO_PORTAL_PID_PATH, so the next uninstall test cannot
// quietly bring the problem back.
//
// It reads source text, so it sees direct calls: uninstall.sh by name, `roborepo uninstall`, or the
// CLI invoked with an "uninstall" argument. Comment lines are skipped so a file that only mentions
// uninstall in prose is not flagged.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));

// Each runs uninstall inside a Docker container, whose process table holds nothing of the host's.
const EXEMPT = new Map([
  ["clean-machine-container-check.mjs", "runs uninstall inside a container"],
  ["clean-machine-install-sandbox.mjs", "runs uninstall inside a container"],
  ["clean-machine-permissions-sandbox.mjs", "runs uninstall inside a container"],
]);

const RUNS_UNINSTALL = /uninstall\.sh\b|roborepo uninstall\b|\[\s*["'`]uninstall["'`]/;
// The helper covers both variables the sweep reads; a shell test sets both itself.
const USES_HELPER = /isolateUninstallProcessSweep|withIsolatedUninstallSweep/;
const SETS_BOTH = (code) => /ROBOREPO_UNINSTALL_PROCESS_ROOT/.test(code) && /ROBOREPO_PORTAL_PID_PATH/.test(code);
const COMMENT = /^\s*(\/\/|#|\*|\/\*)/;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(full);
    return /\.(mjs|js|sh)$/.test(entry.name) ? [full] : [];
  });
}

const self = fileURLToPath(import.meta.url);
const runners = [];
const missing = [];
for (const file of walk(testDir)) {
  if (file === self) continue;
  const relative = path.relative(testDir, file);
  const code = fs.readFileSync(file, "utf8").split("\n").filter((line) => !COMMENT.test(line)).join("\n");
  if (!RUNS_UNINSTALL.test(code)) continue;
  runners.push(relative);
  if (EXEMPT.has(relative)) continue;
  if (!USES_HELPER.test(code) && !SETS_BOTH(code)) missing.push(relative);
}

// Known runners: if the pattern stops seeing these, it has stopped seeing anything.
for (const known of ["managed-uninstall-check.mjs", "package-lifecycle-check.mjs", "test-cli.sh", "test-install-collisions.sh"]) {
  assert.ok(runners.includes(known), `expected to detect ${known} as running uninstall; the pattern has drifted`);
}

assert.deepEqual(
  missing,
  [],
  `these test files run a real uninstall without isolating its process sweep, so running them stops live portals started from this checkout. Call isolateUninstallProcessSweep() from scripts/test/lib/uninstall-process-sweep.mjs (or export ROBOREPO_UNINSTALL_PROCESS_ROOT and ROBOREPO_PORTAL_PID_PATH in a shell test):\n  ${missing.join("\n  ")}`,
);

console.log(`uninstall process isolation checks passed (${runners.length} files run uninstall)`);
