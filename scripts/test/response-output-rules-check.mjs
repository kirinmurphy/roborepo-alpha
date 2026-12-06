#!/usr/bin/env node
// The response-output rules package and the marker packages that used to depend on it.
//
// - Every rules-capable harness renders the same response-output block when enabled, and none of
//   it when disabled.
// - The rules load every turn, so they stay within their size budget and never repeat a sentence
//   the always-on shared fragments already say.
// - The precedence paragraph that keeps outcome, decisions, and evidence status under a caveman
//   mode (the caveman package is archived; the external plugin can still enable one) is rendered.
// - The marker packages stand alone: no `requires`, and each states its own placement.
// - No live file still names the old `response-shape` package.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { harnessIdsWithCapability, renderRulesPreview, renderSharedRulesPreview } from "../cli/rules-render.mjs";
import { loadPackageCatalog } from "../cli/package-catalog.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const rulesPath = path.join(repoRoot, "globals", "packages", "response-output", "rules.md");
const rules = fs.readFileSync(rulesPath, "utf8");
const MAX_RULE_LINES = 100;
// The closing report shape. The plan suite's report template states the last two sentences in the
// same words (plan-suite-skills-check.mjs), so plan and no-plan reports count alike.
const REPORT_SECTIONS = ["Status line", "Plan summary", "Terms (skip if familiar)", "What changed", "Needs you", "Confirm or update", "Next step", "Record"];
const NEEDS_YOU_COUNT = "Under the status line, after a blank line, goes the needs-you line: `Needs you: <n>`, the number of items under Needs you, or `Needs you: nothing`. When the command printed a line there, add ` · needs you: <n>`, or ` · needs you: nothing`, to its end.";
const CONFIRM_OR_UPDATE = "Confirm or update lists its items as `Label: value`; they never block the next step and are not counted.";
const MARKERS = ["impact-awareness", "skill-visibility"];

// ---- Same text in every harness when enabled, none when disabled ----
const harnesses = harnessIdsWithCapability("rules");
assert.ok(harnesses.length >= 3, "claude, codex, and gemini all render rules");
const block = rules.trim();
for (const harness of harnesses) {
  assert.ok(renderRulesPreview(harness, ["response-output"]).includes(block), `${harness} renders the full response-output block`);
  assert.ok(!renderRulesPreview(harness, []).includes("## Response Output"), `${harness} renders none of it when disabled`);
}

// ---- The closing report shape renders in every harness ----
for (const harness of harnesses) {
  const rendered = renderRulesPreview(harness, ["response-output"]);
  const rows = REPORT_SECTIONS.map((section) => rendered.indexOf(`| ${section} |`));
  assert.ok(rows.every((at) => at >= 0), `${harness} renders every closing report section`);
  assert.deepEqual([...rows].sort((a, b) => a - b), rows, `${harness} renders the sections in report order`);
  for (const mark of ["✅", "🟡", "⛔"]) assert.ok(rendered.includes(mark), `${harness} renders the ${mark} mark`);
  assert.ok(rendered.includes(NEEDS_YOU_COUNT), `${harness} renders the needs-you count`);
  assert.ok(rendered.includes(CONFIRM_OR_UPDATE), `${harness} renders Confirm or update as uncounted`);
}
for (const rule of [/Leave out retries, sandbox reruns, and tool workarounds/, /Facts as `Label: value`/, /Name existing features; don't explain them/,
  /Draw a diagram\*\* for three or more connected parts, a sequence of steps, or a before\/after/, /screenshot only when the screen itself is the evidence/]) {
  assert.match(normalize(rules), rule, `the rules state ${rule}`);
}
assert.doesNotMatch(rules, /self-contained wins/, "short reports are no longer overruled by self-containment");

// ---- Size and no duplication of always-on fragments ----
const lineCount = rules.trimEnd().split("\n").length;
assert.ok(lineCount <= MAX_RULE_LINES, `response-output rules are ${lineCount} lines; the budget is ${MAX_RULE_LINES}`);
const shared = normalize(renderSharedRulesPreview());
for (const sentence of sentences(rules)) {
  assert.ok(!shared.includes(sentence), `response-output repeats a shared fragment: "${sentence}"`);
}

// ---- Caveman precedence ----
const alone = normalize(renderRulesPreview("claude", ["response-output"]));
assert.ok(alone.includes("an enabled caveman mode counts as one"), "the caveman precedence sentence renders");
assert.ok(alone.includes("Marking something unverified is evidence status, not hedging."));

// ---- Marker packages stand alone ----
const catalog = loadPackageCatalog({ includeUnavailable: true });
for (const id of MARKERS) {
  const pkg = catalog.find((entry) => entry.id === id);
  assert.ok(pkg, `${id} is in the catalog`);
  assert.deepEqual(pkg.requires ?? [], [], `${id} requires no other package`);
  const markerRules = fs.readFileSync(path.join(repoRoot, "globals", "packages", id, "rules.md"), "utf8");
  assert.match(markerRules, /on its own line at the end of the response, never inside a paragraph/, `${id} states its own placement`);
}

// ---- No live reference to the old package id ----
// Completed and archived plans are history. Queued and in-flight plans are live, except the plan
// that performs the rename, which has to name the old id; it is matched in every lifecycle folder.
const grep = spawnSync("git", [
  "grep", "-l", "response-shape", "--", ".",
  ":(exclude)docs/plans/completed/**",
  ":(exclude)docs/plans/archived/**",
  ":(exclude)docs/plans/*/agent-config-interactive-communication-and-demonstrations.md",
  ":(exclude)scripts/test/response-output-rules-check.mjs",
], {
  cwd: repoRoot,
  encoding: "utf8",
});
assert.equal(grep.stdout.trim(), "", `files still name response-shape:\n${grep.stdout}`);

console.log(`ok: response-output rules (${lineCount} lines, ${harnesses.length} harnesses, markers standalone)`);

function sentences(text) {
  return normalize(text.replace(/```[\s\S]*?```/g, ""))
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[-*#\s]+/, "").trim())
    .filter((sentence) => sentence.split(" ").length >= 6);
}

function normalize(text) {
  return text.replace(/\s+/g, " ");
}
