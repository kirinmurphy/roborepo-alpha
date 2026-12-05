import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-summary-"));
const summaryPath = path.join(root, "summary.md");
try {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./telemetry-oracle-check.mjs", import.meta.url))], {
    encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = fs.readFileSync(summaryPath, "utf8");
  assert.match(result.stdout, /telemetry oracle: PASS/);
  // The summary must report the same totals the oracle printed, whatever the fixtures hold.
  const cases = /^\s*cases: (\d+)/m.exec(result.stdout)?.[1];
  const evidence = /^\s*evidence: (\d+) raw events · (\d+) condition rows · (\d+) marker comparisons · (\d+) regression groups$/m.exec(result.stdout);
  assert.ok(cases && evidence, `oracle stdout lost its totals:\n${result.stdout}`);
  const [, events, conditions, markers, regressions] = evidence;
  assert.ok(Number(cases) > 0 && Number(events) > 0, "the oracle must run at least one case over real events");
  assert.equal(summary, `## Telemetry analytics oracle\n\n✅ Passed\n\n${cases} cases · ${events} raw events · ${conditions} condition rows · ${markers} marker comparisons · ${regressions} regression groups\n`);
  console.log("telemetry oracle job summary: ok");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
