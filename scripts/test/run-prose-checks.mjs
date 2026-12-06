#!/usr/bin/env node

// The baseline check for skill, rule, and doc text edits in this repo: `npm run check:prose`.
//
// It runs the `prose` group in check-groups.json, the rendered-rules check, and the skill audit in
// check mode. Every step must pass inside Claude's shell sandbox and change no tracked file, so the
// command can carry one allow entry in agent-permissions.json and never needs to leave the sandbox.
// That is why the skill audit runs by importing its module instead of calling the `roborepo`
// binary, which cannot run in the sandbox, and why it runs in a child process: `skillAudit` calls
// `process.exit(1)` when the audit is stale.
//
// Every step runs even after one fails; the exit code is 1 when any step failed.

import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

const skillAuditUrl = pathToFileURL(path.join(repoRoot, "scripts", "cli", "skill-audit.mjs")).href;

export const PROSE_STEPS = [
  {
    name: "prose check group",
    command: process.execPath,
    args: [path.join(repoRoot, "scripts", "test", "run-checks.mjs"), "--group", "prose"],
  },
  {
    name: "rendered rules",
    command: "bash",
    args: [path.join(repoRoot, "scripts", "build", "render-rules.sh"), "--check"],
  },
  {
    name: "skill audit",
    command: process.execPath,
    args: [
      "--input-type=module",
      "-e",
      `import { skillAudit } from ${JSON.stringify(skillAuditUrl)}; skillAudit(["--check"]);`,
    ],
  },
];

// Runs each step with the caller's environment and returns 0 when all passed, 1 otherwise.
export function runSteps(steps, { log = console.log, logError = console.error } = {}) {
  const failed = [];
  for (const step of steps) {
    const result = spawnSync(step.command, step.args, { cwd: repoRoot, stdio: "inherit", env: process.env });
    if (result.status === 0) {
      log(`ok: ${step.name}`);
    } else {
      failed.push(step.name);
      logError(`FAIL: ${step.name}${result.error ? ` (${result.error.message})` : ""}`);
    }
  }
  log("");
  log(`prose checks: ${steps.length - failed.length}/${steps.length} passed`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(runSteps(PROSE_STEPS));
}
