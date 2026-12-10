#!/usr/bin/env node
// `npm run check:prose` runs every step even after one fails, reports each, and exits 1 on any
// failure; its `prose` group names only real files; and its skill audit step only checks, never
// rewrites the audit doc.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROSE_STEPS, runSteps } from "./run-prose-checks.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const groups = JSON.parse(fs.readFileSync(path.join(here, "check-groups.json"), "utf8"));

// The prose group exists and names only check files that exist.
assert.ok(Array.isArray(groups.prose) && groups.prose.length > 0, "check-groups.json has a non-empty prose group");
for (const name of groups.prose) {
  assert.ok(fs.existsSync(path.join(here, name)), `prose group names a missing file: ${name}`);
}

// One failing step fails the run, prints FAIL for it, and the steps after it still run.
function stub(name, code) {
  return { name, command: process.execPath, args: ["-e", `process.exit(${code})`] };
}
const lines = [];
const errors = [];
const exitCode = runSteps([stub("first", 0), stub("broken", 1), stub("after", 0)], {
  log: (line) => lines.push(line),
  logError: (line) => errors.push(line),
});
assert.equal(exitCode, 1, "a failing step makes the run exit 1");
assert.deepEqual(errors, ["FAIL: broken"], "the failing step prints one FAIL line");
assert.ok(lines.includes("ok: first"), "the step before the failure reports ok");
assert.ok(lines.includes("ok: after"), "the step after the failure still runs");
assert.equal(runSteps([stub("only", 0)], { log: () => {}, logError: () => {} }), 0, "all passing steps exit 0");

// The real skill audit step passes --check and never --write, so the run changes no tracked file.
const audit = PROSE_STEPS.find((step) => step.name === "skill audit");
assert.ok(audit, "the real step list has a skill audit step");
const auditArgs = audit.args.join(" ");
assert.match(auditArgs, /skillAudit\(\["--check"\]\)/, "the skill audit step runs in check mode");
assert.doesNotMatch(auditArgs, /--write/, "the skill audit step never writes");
assert.ok(
  PROSE_STEPS.every((step) => !step.args.includes("--write")),
  "no real step passes --write",
);

// The skill trigger fixtures and the rendered slash commands are checked too, in check mode and
// without the roborepo binary, which cannot run in Claude's sandbox.
const triggers = PROSE_STEPS.find((step) => step.name === "skill triggers");
assert.match(triggers?.args.join(" ") ?? "", /skillTriggerCheck\(\["--check"\]\)/, "the trigger step runs in check mode");
const slashCommands = PROSE_STEPS.find((step) => step.name === "rendered slash commands");
assert.ok(slashCommands?.args.at(-2).endsWith(path.join("scripts", "build", "render-slash-commands.mjs")), "the slash command step runs the render script");
assert.equal(slashCommands.args.at(-1), "--check", "the slash command step runs in check mode");
assert.ok(PROSE_STEPS.every((step) => step.command !== "roborepo" && !step.args.includes("roborepo")), "no step calls the roborepo binary");

console.log("ok: prose checks runner");
