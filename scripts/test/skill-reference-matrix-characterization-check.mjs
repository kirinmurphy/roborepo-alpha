#!/usr/bin/env node
// Characterizes the mode/reference matrices that `technical-writing` and `plan-write` declare in
// their own `SKILL.md` prose.
//
// Why this exists: an agent routes by reading the "For a named mode, read only the needed
// references" list, and a required reference silently dropped from that list is unobservable — the
// work still gets delivered, just without the rule that would have caught the defect. The specific
// failure this pins is `technical-writing write` producing a document without ever loading the
// Creator/Validator loop, because the loop was listed only under `review`.
//
// The prose is the single source of truth on purpose. A machine-readable manifest would be a second
// copy that can drift from the list the agent actually reads, which yields a green test while the
// real skip happens. So this parses the prose, and treats an unparseable matrix as a failure rather
// than as an empty reference set that trivially passes every assertion below.
//
// Beyond the matrix, the gates and workflows are checked by structure: a section heading exists and
// links the reference it routes to. Exact sentences are not pinned (a reword that keeps the rule
// should not fail this check); the paired-skill tests and the negative checks (a removed trigger or
// prompt must not come back) are the exceptions.
//
// Scope: this checks what the skills *declare*. Whether a given session actually read a reference is
// a runtime question that skill metadata cannot answer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const TECHNICAL_WRITING = "globals/packages/technical-writing/skills/technical-writing";
const PLAN_WRITE = "globals/packages/plan-suite/skills/plan-write";

testMatricesParse();
testWriteModeLoadsTheReviewLoop();
testWriteIsTheOnlyArtifactProducingMode();
testReviewStaysReadOnly();
testCompletionGateIsVisibleFromTheEntryPoint();
testRuleCheckersRejectCounterexamples();
testValidatorRuleSetNamesEveryAuthoringReference();
testPlanWriteCreateRequiresSchemaAndNamespaceResolution();
testPlanWriteCreateRunsBothValidationLayers();
testRoutineRecordsDoNotCascade();
testTechnicalWritingHasNoPlanDependencies();
testPlanWriteNamesConditionalPairedSkillsAndTheirTriggers();
testBothSkillsInstructPairedLoadingWithoutBeingAsked();
testEveryReferencedFileExists();
testNoSkillAsksToEnableAPackage();
console.log("ok: skill reference matrix characterization passed");

// --- matrix parsing ---------------------------------------------------------------------------

// Reads the "For a named mode, read only the needed references" list and returns
// { mode: [reference paths] }. Modes are the leading `` `name` `` of each top-level bullet;
// references are every `references/<file>.md` mentioned on that bullet, including its continuation
// lines. Only the explicit "Always read" bullet folds into every mode. Other non-mode bullets are
// conditional — "Portal-generated prompts: read `references/prompt-contracts.md` when prompt shape
// matters" applies to a situation, not to every mode — so treating them as universal would assert a
// requirement the SKILL.md never states, and a later edit narrowing one could not be detected.
function parseReferenceMatrix(skillRelativePath) {
  const content = read(path.join(skillRelativePath, "SKILL.md"));
  // technical-writing routes by named mode; plan-write takes no mode, so it routes by situation.
  // Both lists share one bullet shape.
  const section = /(?:For a named mode, read only the needed references|Read the references for the situation):\n([\s\S]*?)\n\n/.exec(content);
  assert.ok(section, `${skillRelativePath}/SKILL.md no longer contains a parseable mode/reference list — if the wording changed deliberately, update this parser; do not delete the assertion`);

  const bullets = section[1].split(/\n(?=- )/).map((bullet) => bullet.replace(/\s+/g, " ").trim()).filter(Boolean);
  assert.ok(bullets.length >= 2, `${skillRelativePath}: expected several mode bullets, parsed ${bullets.length}`);

  const matrix = {};
  const universal = [];
  for (const bullet of bullets) {
    const references = [...bullet.matchAll(/references\/[a-z0-9-]+\.md/g)].map((match) => match[0]);
    const mode = /^- `([a-z-]+)`[:,]/.exec(bullet);
    if (mode) matrix[mode[1]] = references;
    else if (/^- Always read\b/i.test(bullet)) universal.push(...references);
  }

  assert.ok(Object.keys(matrix).length >= 2,
    `${skillRelativePath}: parsed no named modes from the reference list — the bullet shape changed and the matrix is now invisible to this test`);
  for (const mode of Object.keys(matrix)) matrix[mode] = [...new Set([...matrix[mode], ...universal])];
  return matrix;
}

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8").replace(/\r\n/g, "\n");
}

// Prose in these files is hard-wrapped, so any sentence-level assertion has to be made against a
// whitespace-collapsed copy. Otherwise a reflow that changes nothing about the meaning breaks the
// test, and the fix people reach for is deleting the assertion.
function flat(relativePath) {
  return read(relativePath).replace(/\s+/g, " ");
}

// The body under a Markdown heading, up to the next heading of the same or a higher level. Fails
// when the heading is missing, so every caller also asserts the heading exists.
function section(relativePath, heading) {
  const level = /^#+/.exec(heading)[0].length;
  const lines = read(relativePath).split("\n");
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.ok(start >= 0, `${relativePath} must keep its "${heading}" section`);
  const end = lines.findIndex((line, index) => index > start && /^#+ /.test(line) && /^#+/.exec(line)[0].length <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

// Sentences of flattened text, without emphasis markers. Only a sentence end splits: an em dash or
// a comma stays inside its sentence, so a clause cannot slip extra output past the check reading it.
function sentences(text) {
  return text.replace(/\*\*/g, "").split(/(?<=[.!?])\s+/).map((sentence) => sentence.replace(/^- /, "").trim()).filter(Boolean);
}

// The Validator's only output is a report: the sentence ends at "a report (of violations)".
function reportIsTheOnlyOutput(text) {
  return sentences(text).some((sentence) => /^(its )?only output is (a |the )?report( of (rule )?(violations|findings))?\.?$/i.test(sentence));
}

// The gate names a pass cap, and every cap it names is 10.
function capsAreTen(text) {
  const caps = [...text.matchAll(/\b(\d+)[- ]pass cap\b|\bcap(?:ped)? (?:is |of |at )?(\d+)/gi)].map((match) => match[1] ?? match[2]);
  return caps.length > 0 && caps.every((cap) => cap === "10");
}

// One sentence requires every pass to be shown, and nothing in it negates that.
function everyPassIsSurfaced(text) {
  return sentences(text).some((sentence) => /\b(every|each) (validator )?pass\b/i.test(sentence)
    && /\b(surfaced|shown|reported)\b/i.test(sentence) && !/\b(not|never|no)\b|n't\b/i.test(sentence));
}

function assertLinks(text, target, message) {
  assert.ok(text.includes(target), message);
}

// A matrix that parses to nothing would make every assertion below vacuously true, so the shape is
// pinned before anything is asserted about its contents.
function testMatricesParse() {
  const writing = parseReferenceMatrix(TECHNICAL_WRITING);
  assert.ok(writing.write, "technical-writing must declare a `write` mode");
  assert.ok(writing.review, "technical-writing must declare a `review` mode");
  assert.ok(writing.write.length >= 4, `\`write\` parsed only ${writing.write.length} references; the list shape likely changed`);

  // plan-write is one atomic command: it creates or updates, and every other lifecycle step is its
  // own suite command.
  const plans = parseReferenceMatrix(PLAN_WRITE);
  for (const situation of ["create", "update"]) {
    assert.ok(plans[situation], `plan-write must declare a \`${situation}\` situation`);
  }
  assert.match(flat(`${PLAN_WRITE}/SKILL.md`), /`\/plan-write` takes no mode/, "plan-write must say it takes no mode argument");
}

// --- technical-writing ------------------------------------------------------------------------

// The core regression. `write` is the artifact-producing mode, so the reference defining the
// completion loop has to be reachable from it — a mandatory finishing step that lives only under
// another mode is a step the artifact-producing path never has to take.
function testWriteModeLoadsTheReviewLoop() {
  const matrix = parseReferenceMatrix(TECHNICAL_WRITING);
  assert.ok(matrix.write.includes("references/review-loop.md"),
    "`technical-writing write` must require references/review-loop.md; without it an agent can follow the documented reference list literally and still deliver an unvalidated document");
  for (const required of ["references/doc-shapes.md", "references/section-guidance.md", "references/representation.md", "references/anti-patterns.md"]) {
    assert.ok(matrix.write.includes(required), `\`write\` must keep requiring ${required}`);
  }
}

// Create, edit, revise, restructure, and update are all `write`. Splitting them into more entry
// points makes mode selection harder without adding a workflow distinction, and a mode nobody
// selects is a mode whose gates never run.
function testWriteIsTheOnlyArtifactProducingMode() {
  const matrix = parseReferenceMatrix(TECHNICAL_WRITING);
  for (const absent of ["edit", "revise", "update", "restructure"]) {
    assert.ok(!matrix[absent], `technical-writing must not declare a separate \`${absent}\` mode; those are forms of \`write\``);
  }
  section(`${TECHNICAL_WRITING}/SKILL.md`, "## Mode Selection");
}

// `review` reports and stops. If it ever implies mutation, the read-only half of the
// Creator/Validator separation collapses and the validator starts grading its own rewrite.
function testReviewStaysReadOnly() {
  const modes = section(`${TECHNICAL_WRITING}/SKILL.md`, "## Mode Selection");
  assertLinks(modes, "`review`", "Mode Selection must define the `review` mode");
  assertLinks(modes, "references/review-loop.md", "`review` must route to the Creator/Validator contract in review-loop.md");
  const reviewMode = flat(`${TECHNICAL_WRITING}/SKILL.md`).split(/(?<=\.)\s/).filter((sentence) => /`review`/.test(sentence)).join(" ");
  assert.match(reviewMode, /read-only|without (changing|editing|modifying)|never (edits|changes|modifies|rewrites)/i,
    "SKILL.md must define `review` as read-only");
  assert.doesNotMatch(reviewMode, /`review` (edits|rewrites|changes|modifies|revises)\b/i, "`review` must not mutate the document");

  // The Validator's bullet, wrapped lines included: up to the next bullet or blank line.
  const validator = /^- \*\*Validator\*\*[^\n]*(?:\n(?!- |\s*\n)[^\n]*)*/m.exec(read(`${TECHNICAL_WRITING}/references/review-loop.md`))?.[0].replace(/\s+/g, " ") ?? "";
  assert.match(validator, /does not write|never (writes|rewrites|edits)|only (reports|output is a report)/i,
    "the Validator role must stay explicitly non-writing");
  assert.ok(reportIsTheOnlyOutput(validator), "the Validator's only output must be a report");
  assert.doesNotMatch(validator, /\b(rewrites|edits|revises) the (doc|document|draft)/i, "the Validator must not rewrite the document");
}

// The gate has to be visible at the entry point, before any reference is opened. That is the whole
// convention: references provide depth, SKILL.md provides gates.
function testCompletionGateIsVisibleFromTheEntryPoint() {
  const gate = section(`${TECHNICAL_WRITING}/SKILL.md`, "## Completion Gate");
  assertLinks(gate, "references/review-loop.md", "the completion gate must point at the loop it requires");
  const text = gate.replace(/\s+/g, " ");
  assert.match(text, /\b(do not|never) (present|deliver|call)\b[^.]*\bfinished\b[^.]*\buntil\b[^.]*\bloop\b/i,
    "the gate must make finishing wait until the Creator/Validator loop has run");
  assert.ok(capsAreTen(text), "the gate must name the 10-pass cap and no other");
  assert.ok(everyPassIsSurfaced(text), "the gate must require every pass to be observable");
}

// The rule checkers must reject wording that keeps the words but drops the rule; each of these
// passed an earlier, looser version of the checks.
function testRuleCheckersRejectCounterexamples() {
  for (const bullet of [
    "- **Validator** — does not write. Its only output is a report and a separate score.",
    "- **Validator** — does not write. Its only output is a report of violations and a score.",
    "- **Validator** — does not write. Its only output is a report — and a separate score.",
    "- **Validator** — does not write. Its only output is a report, plus a score.",
  ]) assert.ok(!reportIsTheOnlyOutput(bullet), `accepted extra Validator output: ${bullet}`);
  assert.ok(reportIsTheOnlyOutput("- **Validator** — does not write. Its only output is a report of violations."), "rejected the report-only wording");

  for (const gate of ["The pass cap is 50.", "Run at least 10 passes; the cap is 50.", "Run 10 passes.", "See `references/review-loop.md`."]) {
    assert.ok(!capsAreTen(gate), `accepted a gate without the 10-pass cap: ${gate}`);
  }
  assert.ok(capsAreTen("The loop stops at the documented 10-pass cap."), "rejected the 10-pass cap wording");

  for (const gate of ["Only the final pass is surfaced.", "Every pass is not surfaced to the user.", "Every pass is never shown.", "Each pass isn't reported."]) {
    assert.ok(!everyPassIsSurfaced(gate), `accepted a gate that does not surface every pass: ${gate}`);
  }
  assert.ok(everyPassIsSurfaced("- Every Validator pass is surfaced to the user in chat, including a pass that finds nothing."), "rejected the every-pass wording");
}

// The scope mismatch this fixes: `write` authored documents under representation.md, but the
// Validator's rule list omitted it — so a document could be authored under a rule nobody checked.
function testValidatorRuleSetNamesEveryAuthoringReference() {
  const loop = read(`${TECHNICAL_WRITING}/references/review-loop.md`);
  const authoring = parseReferenceMatrix(TECHNICAL_WRITING).write
    .filter((reference) => reference !== "references/review-loop.md")
    .map((reference) => path.basename(reference));
  for (const reference of authoring) {
    assert.ok(loop.includes(reference),
      `review-loop.md must name ${reference} in the Validator's applicable rule set; \`write\` authors under it, so leaving it out means authoring against a rule the Validator never checks`);
  }
  section(`${TECHNICAL_WRITING}/references/review-loop.md`, "## Applicable rule set");
}

// --- plan-write ---------------------------------------------------------------------------------

function testPlanWriteCreateRequiresSchemaAndNamespaceResolution() {
  const matrix = parseReferenceMatrix(PLAN_WRITE);
  for (const required of ["references/plan-schema.md", "references/workflow-create.md", "references/writing-guidelines.md"]) {
    assert.ok(matrix.create.includes(required), `\`plan-write create\` must require ${required}`);
  }
  // Creation ends in validation, so the mode producing the plan has to reach the reference that
  // says how the plan is checked — the same reachability rule `write`/review-loop.md follows.
  assert.ok(matrix.create.includes("references/workflow-validate.md"),
    "`plan-write create` must require references/workflow-validate.md; a completion check parked behind another mode is one the creation path never has to run");

  const gates = section(`${PLAN_WRITE}/SKILL.md`, "## Creation Gates");
  assertLinks(gates, "plans-config.json", "the creation gates must name the namespace source file");
  assertLinks(gates, "backlog/", "the creation gates must name the folder a new plan lands in");

  // The identity checkpoint comes before drafting: it precedes the placement and validation sections.
  const createPath = `${PLAN_WRITE}/references/workflow-create.md`;
  const checkpoint = section(createPath, "## Identity checkpoint");
  section(createPath, "## Placing a new plan");
  const create = read(createPath);
  assert.ok(create.indexOf("## Identity checkpoint") < create.indexOf("## Placing a new plan"),
    "the identity checkpoint must come before placing the plan");
  for (const decision of ["Namespace", "Filename", "H1"]) {
    assert.ok(checkpoint.includes(decision), `the identity checkpoint must resolve ${decision}`);
  }
}

// A plan is both a lifecycle artifact and a durable document, and the two validators own different
// things. Either one alone can pass a plan the other would reject.
function testPlanWriteCreateRunsBothValidationLayers() {
  const delivery = section(`${PLAN_WRITE}/references/workflow-create.md`, "## Validation before delivery");
  assertLinks(delivery, "technical-writing", "the create workflow must invoke the technical-writing Validator");
  assertLinks(delivery, "review-loop.md", "the create workflow must point at the Validator contract by path");
  assertLinks(delivery, "workflow-validate.md", "the create workflow must invoke deterministic plan-write validation");
  assertLinks(delivery, "/plan-promote", "a requested start must name the command that performs the next move");

  const validatePath = `${PLAN_WRITE}/references/workflow-validate.md`;
  assertLinks(section(validatePath, "## Deterministic findings"), "plans-config.json", "naming validation reads declared namespaces from the config");
  section(validatePath, "## Repository consistency");
}

// --- paired skills ------------------------------------------------------------------------------

// Both skills state the pairing as an instruction, and neither makes it conditional on the user
// having named the skill. A rule that only fires when asked for is a rule the user is enforcing by
// hand, which is the thing being removed.
function testBothSkillsInstructPairedLoadingWithoutBeingAsked() {
  for (const skill of [PLAN_WRITE, TECHNICAL_WRITING]) {
    const content = flat(`${skill}/SKILL.md`);
    assert.match(content, /## Paired Skills/, `${skill} must declare paired skills at the entry point`);
    assert.match(content, /do not wait to be asked for them by name/,
      `${skill} must instruct paired loading rather than describe a relationship`);
  }
  const loop = flat(`${TECHNICAL_WRITING}/references/review-loop.md`);
  assert.doesNotMatch(loop, /When the user requested them, or when/,
    "the Validator's paired-skill trigger must not lead with an explicit user request; that reintroduces the dependence on being asked");
  assert.match(loop, /an explicit request is one trigger, not the only one/,
    "material relevance is the trigger; a request is one way to reach it");
}

// Routine evidence updates must not enter authoring workflows through a path or a pairing cycle.
function testRoutineRecordsDoNotCascade() {
  const plans = flat(`${PLAN_WRITE}/SKILL.md`);
  const review = flat("globals/packages/plan-suite/skills/plan-review/SKILL.md");
  // Each skill that pairs others keeps that decision in its own section, where the scope rules live.
  section(`${PLAN_WRITE}/SKILL.md`, "## Paired Skills");
  section(`${TECHNICAL_WRITING}/SKILL.md`, "## Paired Skills");
  section("globals/packages/plan-suite/skills/plan-review/SKILL.md", "## Paired Skills");
  section("globals/system/skills/roborepo-support/SKILL.md", "### Pairing another skill");
  assert.doesNotMatch(plans, /`technical-writing` \| \*\*Always\*\*/, "sync must not unconditionally load prose validation");
  assert.doesNotMatch(review, /`technical-writing` \| Writing findings and the review record/, "ordinary review must not start document authoring");
  // plan-review owns its record format and approval.
  section("globals/packages/plan-suite/skills/plan-review/SKILL.md", "### 4. Record the review");
  section("globals/packages/plan-suite/skills/plan-review/SKILL.md", "### Approval");
  assertLinks(read(`${PLAN_WRITE}/references/workflow-update.md`), "workflow-validate.md", "sync must retain schema validation");
  const feature = flat("globals/packages/feature-verification/skills/feature-verification/SKILL.md");
  assert.doesNotMatch(feature, /or any completion report/, "a completion report alone must not trigger another workflow");
}

function testTechnicalWritingHasNoPlanDependencies() {
  const directory = path.join(repoRoot, TECHNICAL_WRITING);
  for (const relativePath of fs.readdirSync(directory, { recursive: true })) {
    if (!relativePath.endsWith(".md")) continue;
    const content = read(path.join(TECHNICAL_WRITING, relativePath));
    assert.doesNotMatch(content, /\bplan-[a-z-]+\b|docs\/plans/,
      `${relativePath}: technical-writing must not route to plan skills or repository-specific plan folders`);
  }
}

// Conditional skills need their trigger written down. "Load when relevant" defers the judgment back
// to the reader and is why these get skipped.
function testPlanWriteNamesConditionalPairedSkillsAndTheirTriggers() {
  const skill = flat(`${PLAN_WRITE}/SKILL.md`);
  // Each row loads at a named mode, never on a judgment of what the plan is about: an agent can
  // talk itself out of "the plan proposes tests", not out of the mode it is in.
  for (const paired of ["technical-writing", "code-style", "test-harness"]) {
    assert.ok(skill.includes(`| \`${paired}\` | requires | Create or Revise, under \`## Create, Revise, or Sync\`; not Sync |`),
      `${paired} must load at plan-write's Create or Revise mode, not on a subject-matter condition`);
  }
  assert.match(skill, /## Create, Revise, or Sync Load first, for Create or Revise: `technical-writing`, `code-style`, `test-harness`\./,
    "the mode section must open by naming the skills to load");
  assert.match(skill, /State which paired skills/,
    "loaded skills must be reported, or a skipped one is indistinguishable from one that did not apply");
}

// --- reachability -------------------------------------------------------------------------------

// A matrix entry pointing at a file that does not exist routes an agent to nothing, and the failure
// is silent: the reference simply cannot be read.
function testEveryReferencedFileExists() {
  for (const skill of [TECHNICAL_WRITING, PLAN_WRITE]) {
    for (const [mode, references] of Object.entries(parseReferenceMatrix(skill))) {
      for (const reference of references) {
        const full = path.join(repoRoot, skill, reference);
        assert.ok(fs.existsSync(full), `${skill} \`${mode}\` requires ${reference}, which does not exist`);
      }
    }
  }
}

// Recommendations are offered once, when their parent package is enabled. At run time a skill skips
// an unavailable recommendation and names the skip; it never asks the user to enable a package.
function testNoSkillAsksToEnableAPackage() {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md") && full.includes(`${path.sep}skills${path.sep}`)) files.push(full);
    }
  };
  walk(path.join(repoRoot, "globals/packages"));
  assert.ok(files.length > 10, `expected the package skills and references, found ${files.length}`);
  const prompt = /enable it,? or skip it|is not enabled\. enable|asks? the user to enable|host's skill\/package manager/i;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8").replace(/\s+/g, " ").replace(/never ask the user (?:mid-run )?to enable a package/gi, "");
    const hit = prompt.exec(text);
    assert.ok(!hit, `${path.relative(repoRoot, file)} asks the user to enable or skip a package: "${hit?.[0]}"`);
  }
}
