// Destination readiness policy: what a plan document must look like to belong in each lifecycle
// folder. One validator per destination, selected from a declarative map, so adding a lifecycle
// state means adding an entry here rather than extending a conditional inside the move logic.
//
// Everything in this module is pure — it reads a parsed document descriptor and returns findings.
// It never touches the filesystem and never mutates its input, which is what lets the same code
// run from the scanner (deriving plan.readiness), from the lifecycle transitions (gating a move),
// and from the tests, with no divergence between them.
//
// Universal rules run for every destination. Per-destination rules run on top. Backlog and
// Archived add almost nothing, which is the intent: they are resting states, not claims about
// the work being ready or finished.
import { finding } from "./findings.mjs";
import { SECTION_SYNONYMS, SECTION_FINDING_CODES } from "./section-synonyms.mjs";

// Adapts a parsed document into the small read-only surface the validators need, so each
// validator reads as a list of requirements rather than a tangle of optional chaining.
export function describeDocument(parsed, { normalizeHeading }) {
  const headingNames = new Set(parsed.headings.map((h) => normalizeHeading(h.text)));
  return {
    title: parsed.title,
    frontmatter: parsed.frontmatter,
    taskCounts: parsed.taskCounts,
    notTested: parsed.notTested || { present: false, entries: [], unchecked: 0 },
    postMerge: parsed.postMerge || { present: false, entries: [], unchecked: 0 },
    has: (section) => SECTION_SYNONYMS[section].some((name) => headingNames.has(name)),
    // Presence alone isn't evidence — a bare heading with nothing under it (before the next
    // heading or EOF) doesn't count as having real content.
    hasContent: (...names) =>
      parsed.headings.some((h) => names.includes(normalizeHeading(h.text)) && h.hasContent),
  };
}

// The destination-policy map, keyed by the state ids declared in manifests/platform/plan-lifecycle.json.
// A lifecycle absent from this map (notably "unclassified") gets the universal rules only — it has
// no destination contract of its own because it isn't a place a plan is ever deliberately moved to.
export const lifecyclePolicies = {
  backlog: validateBacklog,
  ready: validateReady,
  active: validateActive,
  review: validateReview,
  completed: validateCompleted,
  archived: validateArchived,
};

// The single entry point. Returns findings for `lifecycle`, universal rules first, then that
// destination's own. `ready` drives both the scanner's readiness chip and the move gate.
export function validateForLifecycle(parsed, { lifecycle, normalizeHeading }) {
  const doc = describeDocument(parsed, { normalizeHeading });
  const policy = lifecyclePolicies[lifecycle];
  const findings = [
    ...universalFindings(doc, { lifecycle }),
    ...(policy ? policy(doc) : []),
  ];
  return { ready: findings.length === 0, findings };
}

function missingSection(section) {
  return finding(SECTION_FINDING_CODES[section], { meta: { accepted: SECTION_SYNONYMS[section] } });
}

// Applies to every destination: the frontmatter contract plus the sections that make a plan
// document legible at all.
function universalFindings(doc, { lifecycle }) {
  const findings = [];
  if (!doc.title) findings.push(finding("MISSING_TITLE"));
  if (!doc.frontmatter.id) findings.push(finding("MISSING_ID"));
  // A file outside any lifecycle folder is misplaced, but still gets every section check below —
  // the misplacement is one more finding, not a reason to stop describing the document.
  if (!lifecyclePolicies[lifecycle]) findings.push(finding("UNCLASSIFIED_LOCATION"));
  for (const section of ["summary", "goals", "context", "design", "criteria"]) {
    if (!doc.has(section)) findings.push(missingSection(section));
  }
  return findings;
}

// Built work no test covers stays a finding while its entry is open: until an agent runs the check
// and records the evidence, or the user confirms a check only a person can make. Active plans carry
// these while work continues; /plan-close refuses to complete a plan while any remain.
function notTestedFindings(doc) {
  const { unchecked } = doc.notTested;
  return unchecked > 0 ? [finding("UNCONFIRMED_NOT_TESTED", { count: unchecked })] : [];
}

// What an open entry must contain to say why an agent cannot clear it: one of the two markers as
// its own word, with a reason after it. A bare marker explains no more than a missing one.
const NOT_TESTED_REASON = /\b(?:needs a person|blocked):\s+\S/i;
// What an open `## Post-merge checks` entry must contain: why the check cannot run before landing.
const POST_MERGE_REASON = /\bneeds the merge:\s+\S/i;
// A cleared entry's evidence, in either section: any text after a spaced em dash. The wording is the
// skills' to prescribe; entries cleared before that wording existed stay valid.
const RESOLUTION = /\s—\s+\S/;

// The `## Not tested` entries that explain nothing: open with no reason an agent cannot clear them,
// or checked with no evidence. Whether a stated reason is true is a judgment this cannot make.
export function unexplainedNotTested(entries) {
  return entries.filter((entry) => !(entry.done ? RESOLUTION : NOT_TESTED_REASON).test(entry.text));
}

// Kept apart from notTestedFindings because Completed reuses that one: a completed plan may hold
// entries cleared before evidence was required, and close already refuses any open entry.
function unexplainedNotTestedFindings(doc) {
  return entriesFinding("NOT_TESTED_UNEXPLAINED", unexplainedNotTested(doc.notTested.entries));
}

// Open post-merge checks are not a finding before the work lands, so only an entry that explains
// nothing is reported: open with no reason it needs the merge, or checked with no evidence.
function unexplainedPostMergeFindings(doc) {
  return entriesFinding("POST_MERGE_CHECK_UNEXPLAINED",
    doc.postMerge.entries.filter((entry) => !(entry.done ? RESOLUTION : POST_MERGE_REASON).test(entry.text)));
}

// On a completed plan every check must be settled with evidence. An open entry is reported once, as
// open, whether or not it gives a reason.
function unsettledPostMergeFindings(doc) {
  const { entries } = doc.postMerge;
  return [
    ...entriesFinding("UNCONFIRMED_POST_MERGE_CHECK", entries.filter((entry) => !entry.done)),
    ...entriesFinding("POST_MERGE_CHECK_UNEXPLAINED", entries.filter((entry) => entry.done && !RESOLUTION.test(entry.text))),
  ];
}

// One finding that names `entries`, or none when there are none.
function entriesFinding(code, entries) {
  if (!entries.length) return [];
  return [finding(code, {
    count: entries.length,
    meta: { entries: entries.map(({ line, text, done }) => ({ line, text, done })) },
  })];
}

// Backlog holds anything not yet started: proposed, draft, blocked, or ready. The only extra
// requirement is knowing what the next step would be.
function validateBacklog(doc) {
  const findings = [];
  if (!doc.frontmatter.next_action) findings.push(finding("MISSING_NEXT_ACTION"));
  return findings;
}

// What makes a plan workable: a next step, an approach, a definition of done, and blockers that
// actually name something. Ready, Active, and Review all require it.
function workableFindings(doc) {
  const findings = [];
  if (!doc.frontmatter.next_action) findings.push(finding("MISSING_NEXT_ACTION"));
  if (!doc.has("design")) {
    findings.push(finding("MISSING_IMPLEMENTATION_CONTEXT", { meta: { accepted: SECTION_SYNONYMS.design } }));
  }
  if (!doc.has("criteria")) {
    findings.push(finding("MISSING_SUCCESS_CRITERIA", { meta: { accepted: SECTION_SYNONYMS.criteria } }));
  }
  const blockers = doc.frontmatter.blocked_by || [];
  const empty = blockers.filter((item) => !item || !item.trim());
  if (empty.length) findings.push(finding("EMPTY_BLOCKER_ENTRY", { count: empty.length }));
  return findings;
}

// Ready is a promise that implementation can start without another planning pass, so it requires
// everything Active does before any work exists to leave untested.
function validateReady(doc) {
  return workableFindings(doc);
}

// Active means someone can pick this up and work it now. Built work no test covers may accumulate
// here; it is reported, and each entry is run or explained before the plan moves to Review.
function validateActive(doc) {
  return [...workableFindings(doc), ...notTestedFindings(doc), ...unexplainedNotTestedFindings(doc), ...unexplainedPostMergeFindings(doc)];
}

// Review holds finished implementation awaiting QA and approval. It is still worked — findings get
// fixed here — so it applies the Active rules unchanged.
function validateReview(doc) {
  return validateActive(doc);
}

// Completed asserts the work is finished, so nothing may remain outstanding: no unchecked tasks,
// no next action, no blockers, no unsettled post-merge check, and some record of how it was verified.
function validateCompleted(doc) {
  const findings = [];
  const { total } = doc.taskCounts;
  const remaining = doc.taskCounts.remaining - doc.postMerge.unchecked;
  if (remaining > 0) findings.push(finding("UNCHECKED_REQUIRED_TASKS", { count: remaining, meta: { remaining, total } }));
  if (doc.frontmatter.next_action) {
    findings.push(finding("NEXT_ACTION_REMAINS", { meta: { value: doc.frontmatter.next_action } }));
  }
  const blockers = doc.frontmatter.blocked_by || [];
  if (blockers.length) findings.push(finding("BLOCKERS_REMAIN", { count: blockers.length, meta: { blockers } }));
  if (!doc.hasContent("verification")) findings.push(finding("MISSING_VERIFICATION"));
  findings.push(...notTestedFindings(doc), ...unsettledPostMergeFindings(doc));
  return findings;
}

// Archived is explicit termination or historical retention — deliberately not a claim that the
// work finished, so it requires none of Completed's evidence. It only objects to a plan still
// advertising a next action, which would contradict being archived.
function validateArchived(doc) {
  const findings = [];
  if (doc.frontmatter.next_action) {
    findings.push(finding("ARCHIVED_NEXT_ACTION", { meta: { value: doc.frontmatter.next_action } }));
  }
  return findings;
}
