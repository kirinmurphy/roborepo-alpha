#!/usr/bin/env node
// The response-output rules package and the marker packages that used to depend on it.
//
// - Every rules-capable harness renders the same response-output block when enabled, and none of
//   it when disabled.
// - The rules load every turn, so they stay within their word budget and never repeat a sentence
//   the always-on shared fragments already say.
// - The closing report is a one-line outline here; plan commands take the full shape from the plan
//   suite's completion report reference (plan-suite-skills-check.mjs).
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
const MAX_RULE_WORDS = 360;
// What the short rules must still say.
const KEPT = ["**Headline first.**", "**Outcome before mechanism.**", "**Short by default.**", "**Assume no memory of the session.**",
  "Before asking for a decision, state the situation, why it needs deciding, and what each option changes for them.", "✓ only for an executed check that passed",
  "◎ for behavior observed but not asserted, never presented as passed", "✗ for a failure", "`Needs you: <n>` or `Needs you: nothing`",
  "ends with what needs the reader"];
const REPORT_SECTIONS = ["What changed, ", "Needs you, ", "Next step, ", "Record ("];
const MARKERS = ["impact-awareness"];

// ---- Same text in every harness when enabled, none when disabled ----
const harnesses = harnessIdsWithCapability("rules");
assert.ok(harnesses.length >= 2, "claude and codex both render rules");
const block = rules.trim();
for (const harness of harnesses) {
  assert.ok(renderRulesPreview(harness, ["response-output"]).includes(block), `${harness} renders the full response-output block`);
  assert.ok(!renderRulesPreview(harness, []).includes("## Response Output"), `${harness} renders none of it when disabled`);
}

// ---- What the short rules keep, in every harness ----
for (const harness of harnesses) {
  const rendered = normalize(renderRulesPreview(harness, ["response-output"]));
  for (const clause of KEPT) assert.ok(rendered.includes(clause), `${harness} renders: ${clause}`);
  const rows = REPORT_SECTIONS.map((section) => rendered.indexOf(section));
  assert.ok(rows.every((at) => at >= 0), `${harness} renders every closing report section`);
  assert.deepEqual([...rows].sort((a, b) => a - b), rows, `${harness} renders the sections in report order`);
  for (const mark of ["✅", "🟡", "⛔"]) assert.ok(rendered.includes(mark), `${harness} renders the ${mark} mark`);
}

// ---- Size and no duplication of always-on fragments ----
const wordCount = rules.trim().split(/\s+/).length;
assert.ok(wordCount <= MAX_RULE_WORDS, `response-output rules are ${wordCount} words; the budget is ${MAX_RULE_WORDS}`);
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

console.log(`ok: response-output rules (${wordCount} words, ${harnesses.length} harnesses, markers standalone)`);

function sentences(text) {
  return normalize(text.replace(/```[\s\S]*?```/g, ""))
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.replace(/^[-*#\s]+/, "").trim())
    .filter((sentence) => sentence.split(" ").length >= 6);
}

function normalize(text) {
  return text.replace(/\s+/g, " ");
}
