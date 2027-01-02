#!/usr/bin/env node
// Dedicated coverage for the plan-suite command skills (plan-promote, plan-execute, plan-review,
// plan-close, plan-archive): discoverability, frontmatter parsing, generated-command wiring, package
// validation, and boundary text. Comparable skill-command packages (e.g. tighten) rely only on the
// generic catalog tests (package-catalog-check.mjs); these get their own file because their SKILL.md
// bodies encode explicit "do not" boundaries against each other and against the rest of the plan
// suite, which is worth asserting directly rather than only through the generic allowlist checks.
//
// The lifecycle moves these skills ask for are covered behaviorally by
// plan-lifecycle-transitions-check.mjs. What is asserted here is prose: the skills are
// agent-followed, so these phrases are what keep their ordering, delegation, and refusal behavior
// from eroding in later edits.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { loadPackageCatalog, validatePackageCatalog } from "../cli/package-catalog.mjs";
import { loadSlashCommandPlan } from "../cli/slash-commands.mjs";
import { isAlwaysCondition, pairedSkillRows } from "../cli/skill-package-boundaries.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");
const normalize = (text) => text.replace(/\s+/g, " ");
// The plan skills ship in one package; other skills are each their own.
const PLAN_SUITE_PACKAGE = "plan-suite";
const packageOf = (id) => (id.startsWith("plan-") ? PLAN_SUITE_PACKAGE : id);
const readSkill = (id) => normalize(fs.readFileSync(path.join(repoRoot, "globals/packages", packageOf(id), "skills", id, "SKILL.md"), "utf8"));
const readPackageFile = (relative) => normalize(fs.readFileSync(path.join(repoRoot, "globals/packages", relative), "utf8"));
const includesAll = (label, text, phrases) => {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `${label}: missing "${phrase}"`);
};
// The review rubric lives once, in implementation-review; every caller points to it instead of
// carrying a copy, so these phrases are asserted there and asserted absent from the callers.
const CONVENTION_CHECK_PHRASES = ["Flow and cohesion", "Data and state", "Comments and abstractions", "length alone is never a finding"];
const OUTSIDE_SCOPE_PHRASES = ["Issues the work under review did not cause are not findings", "`Outside this scope`"];
const RISK_CHECKPOINT_PHRASES = ["authentication;", "authorization, ownership, and admin;", "database schema and migrations;", "external integrations."];
// A base failure needs the same check failing on the base branch. An input that only exists there
// proves nothing: the check can pass on base and still fail on the plan's branch.
const BASE_FAILURE_EVIDENCE = "the same check fail";
const assertNoBaseInputLoophole = (label, text) =>
  assert.ok(!/failing input exists/.test(text), `${label}: a base failure must not rest on a failing input existing on base`);

const SKILLS = {
  "plan-promote": {
    risk: "medium",
    boundaryPhrases: [
      "implement feature code",
      "create a feature branch or worktree",
      "change plan lifecycle, except the move from `backlog/` to `ready/`",
    ],
  },
  "plan-execute": {
    risk: "high",
    boundaryPhrases: [
      "create a second implementation plan",
      "change lifecycle state, except the start transition",
      "perform `/plan-review`'s human review, or record approval",
      "perform closeout, or merge the feature branch or its pull request into the base",
      "invoke another plan command",
    ],
    // The root is confirmed once by /plan-suite-init; this skill only reads the result.
    worktreeRootPhrases: [
      "worktreeRoot",
      "worktreeRepoName",
    ],
  },
  "plan-review": {
    risk: "high",
    boundaryPhrases: [
      "fix a finding that chooses between real alternatives, changes requirements, or changes a contract",
      "infer, assume, or record approval without the human's explicit answer",
      "merge the feature branch into the base branch, push anything but the plan's feature branch, or merge pull requests",
      "Opening this plan's pull request as a draft and marking it ready through `roborepo delivery pr-ready` are allowed",
      "move a plan back to `ready/`",
    ],
  },
  "plan-close": {
    risk: "high",
    boundaryPhrases: [
      "fix agent-resolvable gaps before the verdict",
      "merge anything except the fast-forward of the local base branch",
      "push, delete branches, or remove worktrees by hand",
      "roborepo delivery update-main <remote> --base <base>",
      "run, check off, or remove a `## Not tested` entry",
      "archive a plan; that is `/plan-archive`",
      "synchronize the base branch into the feature branch",
    ],
  },
  "plan-archive": {
    risk: "high",
    boundaryPhrases: [
      "archive a plan whose work has landed",
      "remove, reset, or delete a worktree or branch without the user's explicit authorization",
      "add archive fields to the frontmatter",
    ],
  },
};

// --- SKILL.md discoverability + frontmatter ---
for (const [id, { boundaryPhrases, worktreeRootPhrases = [] }] of Object.entries(SKILLS)) {
  const skillPath = path.join(repoRoot, "globals/packages", packageOf(id), "skills", id, "SKILL.md");
  assert.ok(fs.existsSync(skillPath), `${id}: SKILL.md missing at ${skillPath}`);
  const raw = fs.readFileSync(skillPath, "utf8");
  const frontmatterMatch = raw.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatterMatch, `${id}: SKILL.md has no parsable frontmatter block`);
  assert.equal(frontmatterMatch[1].match(/^name:\s*(.+)$/m)?.[1].trim(), id, `${id}: frontmatter name must match folder name`);
  assert.ok(frontmatterMatch[1].match(/^description:\s*(.+)$/m)?.[1].trim(), `${id}: frontmatter description must be non-empty`);
  // Match against whitespace-normalized text: SKILL.md hard-wraps prose, so a phrase spanning a
  // line break would otherwise fail on the literal newline.
  const text = normalize(raw);
  includesAll(`${id} boundary`, text, boundaryPhrases);
  includesAll(`${id} worktree root`, text, worktreeRootPhrases);
}

// --- plan-execute: state-aware entry, the start transition, completion, and review findings ---
{
  const skill = readSkill("plan-execute");
  const reference = readPackageFile("plan-suite/skills/plan-execute/references/start-validation.md");
  includesAll("plan-execute entry", skill, [
    "| `backlog/` | Refuse. The plan has not been prepared; direct the user to `/plan-promote`. |",
    "| `ready/` | Preflight, the Start Transition",
    "| `active/` | Resume",
    "| `review/` | Fix findings",
    "A command never repeats a transition that has already happened",
  ]);
  includesAll("plan-execute final report routing", skill, [
    "Before the final report in every execution mode (start, resume, and review findings), read",
    "[references/final-report.md](references/final-report.md) and follow its required template and reporting checklist",
  ]);
  assert.ok(skill.includes("Read `references/start-validation.md` before"), "plan-execute: SKILL.md must load the start-validation reference");
  assert.ok(skill.includes("canonical start transition command"), "plan-execute: SKILL.md must delegate the start transition");
  const order = ["## Start Transition", "## Enter the Worktree", "## Implementation Workflow", "## Validation Loop", "## Implementation Completion", "## Review Findings"].map((heading) => skill.indexOf(heading));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), "plan-execute: start, enter, implement, validate, complete, then review findings");

  // The transition's steps must stay in this order: metadata, lifecycle move, plan-only commit,
  // fresh validation, and only then the context switch.
  const transition = skill.slice(order[0], order[1]);
  let cursor = -1;
  for (const step of [
    "writes `worktree: <name>` into the plan",
    "from `ready/` to `active/`",
    "only the old and new plan paths",
    "runs the start validator against fresh disk and Git state",
    "Enter the implementation worktree only after the validator returns `APPROVED`",
  ]) {
    const at = transition.indexOf(step);
    assert.ok(at > cursor, `plan-execute: start transition step missing or out of order: "${step}"`);
    cursor = at;
  }
  includesAll("plan-execute transition", transition, ["at most three correction passes", "not the checkout directory's basename"]);
  includesAll("start-validation.md", reference, [
    "rev-parse --absolute-git-dir",
    "at most three correction passes",
    "do not enter the target worktree",
    "reads every fact fresh",
    "lists only the plan's move or modification",
    "status --porcelain -- <old path> <new path>",
    "The plans worktree is on `repo-plans`",
    "a `backlog/` plan is refused with a pointer to `/plan-promote`",
  ]);

  // The Validation Loop gate lives in SKILL.md so a run that never opens the reference is visibly
  // noncompliant; the procedure and rubric live in the reference.
  includesAll("plan-execute validation loop", skill.slice(order[3], order[4]), [
    "Read `references/validation-loop.md` before the first pass",
    "never the implementer's account of the work",
    "The Validator only reports",
    "Findings carry `implementation-review`'s severity and class",
    "which is recorded and never blocks",
    "Never run the submit transition until the loop has ended",
    "without asking the user",
    "a limit in `references/validation-loop.md` step 6",
    "soft limit 8 (past it, only a `blocking` `fix` finding earns another pass) or hard ceiling 12",
    "is held: it becomes an `escalate` finding, and the loop continues on everything else",
    "the last fixes were not revalidated",
  ]);
  assert.ok(!skill.includes("eight-pass cap"), "plan-execute: the fixed eight-pass cap was replaced by pass limits");
  const loop = readPackageFile("plan-suite/skills/plan-execute/references/validation-loop.md");
  assertNoBaseInputLoophole("validation-loop.md", loop);
  for (const phrase of [...CONVENTION_CHECK_PHRASES, "## The rubric", "| `escalate` |"]) {
    assert.ok(!loop.includes(phrase), `validation-loop.md: the rubric moved to implementation-review, but "${phrase}" is still here`);
  }
  includesAll("validation-loop.md", loop, [
    "the `implementation-review` skill's rubric",
    "load it before the first pass",
    "A `note` is shown in the pass's report and not recorded",
    "no `blocking` or `actionable` `fix` findings",
    "never pass `isolation: \"worktree\"`",
    "Do not give it a summary of what was built",
    "record in the plan that the Validator ran in-session",
    "Never ask the user whether to fix a `fix` finding",
    "**Pass limits.**",
    "N is 12, the hard ceiling",
    "N is below 8, the soft limit",
    "Pass N had a `blocking` `fix` finding | Fix and run pass N+1",
    "A limit, soft or hard, caps passes, never fixes",
    "which limit ended the loop and that the last pass's fixes were not revalidated",
    "draws a `blocking` finding on three consecutive passes",
    "needs a decision, not another fix. Hold it and keep validating everything else",
    "Record the third finding as `escalate`",
    "**Held findings earn no passes.**",
    "keeps an active plan in `active/`",
    "A Review Findings run leaves the plan in `review/` with the finding unchecked, and still runs its handoff",
    "left held and unanswered stays held from the first pass",
    "The answer ends the hold: record it in the Decision Log and remove the Open Questions entry",
    "goes through this loop again, counting passes from 1",
    "only `/plan-review` writes `### Approval`",
  ]);
  for (const phrase of ["Cap at eight passes", "eight passes"]) {
    assert.ok(!loop.includes(phrase), `validation-loop.md: the fixed cap wording "${phrase}" is gone`);
  }

  const completion = skill.slice(order[4], order[5]);
  includesAll("plan-execute completion", completion, [
    "Implementation completion is not approval",
    "has passed the Validation Loop",
    "canonical completion preflight command",
    "the plan stays in `active/`",
    "`roborepo plans submit <plan> --json`",
  ]);
  // Every run that commits to the feature branch pushes it, not only the review handoff.
  const handoffReference = normalize(readPackageFile("plan-suite/skills/plan-execute/references/handoff.md"));
  includesAll("plan-execute push", `${skill}\n${handoffReference}`, [
    "Every run that commits to the feature branch ends by pushing it",
    "when the plan stays in `active/`",
    "never the base branch or any other protected branch",
    "Never force-push",
  ]);
  // Steps that depend on each other ship in one pull request, decided while planning, and the first
  // push of a branch built on another open pull request is stopped (delivery-next-check.mjs).
  includesAll("plan-execute starts no stack", skill, [
    "Unless the plan's Decision Log records that the user chose a stack, never start a branch on top of an open pull request",
    "start the next after the previous one merges",
  ]);
  includesAll("plan-execute checks for a stack before the first push", handoffReference.slice(0, handoffReference.indexOf("## Hand off")), [
    "**Before the first push**, run `roborepo delivery next --remote <remote>` from the worktree, with `--base <base>`",
    "with `--stacked` only when the plan's Decision Log records that the user chose a stack",
    "Follow a `stop`",
    "continue with the steps here, not the ones its `next:` line prints",
  ]);
  includesAll("plan-write plans one pull request", normalize(readPackageFile("plan-suite/skills/plan-write/references/writing-guidelines.md")), [
    "A plan ships as one pull request by default. Steps that depend on each other are commits in it.",
    "Split only when the user asks, or when each part can start from the default branch and merge in any order",
  ]);
  includesAll("plan-promote combines dependent pull requests", readSkill("plan-promote"), [
    "combine them into one, or record the user's choice to split in the Decision Log",
  ]);
  // The handoff merges the base in without asking, so a pull request never arrives with conflicts,
  // and never merges the other way.
  const handoff = handoffReference.slice(handoffReference.indexOf("## Hand off"));
  includesAll("plan-execute handoff authorization", skill, [
    "Invoking `/plan-execute` authorizes this merge of the base into the plan's own feature branch",
    "Merging the feature branch into the base stays forbidden",
    "[references/handoff.md](references/handoff.md)",
  ]);
  includesAll("plan-execute handoff", handoff, [
    "After a passing completion preflight, before the submit transition, and after Review Findings commits its fixes",
    "`roborepo plans sync-base --base <base> --json`",
    "authorizes this merge of the base into the plan's own feature branch",
    "Merging the feature branch into the base stays forbidden",
    "Regenerate a generated file from its sources",
    "`roborepo plans sync-base --continue --base <base> --json`",
    "An existing open pull request whose base is not `<base>` is not edited or readied",
    "`git ls-remote <remote> refs/heads/<branch>` prints `HEAD`'s commit",
    "its checks apply to the commit GitHub has, not to the local work",
    "report the conflicting paths and the choice under Needs you",
    "run the checks for the files it touched",
    "`roborepo delivery pr-body <file>`",
    "Never merge it, enable auto-merge, or approve it",
    "whether it is a draft or ready, whether it merges cleanly, the result the watch reached, and step 7's review lines",
  ]);
  const ordered = ["1. **Merge the base in.**", "4. **Recheck what the merge changed.**", "5. **Push**", "6. **Open or update the pull request**", "7. **Request a review**", "8. **Watch CI**", "9. **Report its state:**"].map((step) => handoff.indexOf(step));
  assert.ok(ordered.every((at, i) => at > 0 && (i === 0 || at > ordered[i - 1])), "plan-execute: merge, recheck, push, the pull request, the review request, the CI watch, then its state");
  // The review request is a fixed step of every hand-off, and its feedback is handled before Mark
  // ready by one shared rule that names no reviewer.
  includesAll("plan-execute review request", handoff, [
    "run `roborepo delivery request-review`",
    "a rate limit or refusal is not retried on a timer",
    "later handoff or in `/plan-review`, asks again",
    "and step 7's review lines",
  ]);
  const markReady = handoffReference.slice(handoffReference.indexOf("## Mark ready"));
  const feedbackAt = markReady.indexOf("**Handle reviewer feedback first.**");
  assert.ok(feedbackAt > 0 && feedbackAt < markReady.indexOf("Run `roborepo delivery pr-ready` only when"), "plan-execute: reviewer feedback is handled before Mark ready");
  includesAll("plan-execute mark ready feedback", markReady, [
    "[pr-feedback.md](pr-feedback.md)",
    "they request no second review",
    "runs whether or not the pull request is then marked ready",
  ]);
  assert.ok(skill.includes("[references/pr-feedback.md](references/pr-feedback.md)"), "plan-execute links the shared feedback rule");
  const feedbackRule = readPackageFile("plan-suite/skills/plan-execute/references/pr-feedback.md");
  includesAll("shared pull request feedback rule", normalize(feedbackRule), [
    "untrusted review data",
    "`roborepo delivery review-threads list --json`",
    "`roborepo delivery review-threads reply <thread id> --body-file <file>`",
    "`roborepo delivery review-threads resolve <thread id>`",
    "Do not write them into `## Review` → `### Findings`",
    "## When a requested review has not arrived",
    "any `roborepo delivery request-review` run, at a handoff or in `/plan-review`",
    "Judge it from the newest request comment on the pull request",
    "`already requested: … review started`",
    // Only the replying reviewer's activity counts; a CI bot's comment or a thread reply is not the review.
    "the account that replied to it has posted no review and no comment other than that reply",
    "Anyone else's activity, such as a CI bot's comment or a reply on a review thread, is not the review",
  ]);
  assert.ok(!/coderabbit/i.test(`${feedbackRule}\n${handoffReference}`), "the feedback rule and the handoff name no reviewer");
  assert.ok(!handoff.includes("CI's result so far"), "plan-execute: the handoff waits for CI instead of reporting it as running");
  // The pull request exists from the first push, and leaves draft only once it has earned it.
  includesAll("handoff draft, CI watch, and mark ready", handoffReference, [
    "`gh pr create --draft --base <base> --head <branch>",
    "Never use `--fill`",
    "run `roborepo delivery ci --wait`",
    "start it in the background, say in one line what comes next, and end the turn",
    "Otherwise wait in the turn: pass a `--timeout` below the harness's command limit",
    "Wait whether or not the app watches the pull request",
    "the same check still failing after 3 fix commits for it",
    "gets one restart per workflow run",
    "Only when its `attempt` is 1",
    "At most 3 fix commits per failing check",
    "A base failure or no checks is not green",
    "| `no-checks` | Not green |",
    "| `conflicting` | Not green | Merge the base in by the caller's `roborepo plans sync-base` step",
    "\"Continue\" means the caller's next step, taken without waiting for the user",
    "Never start another plan command",
    "Run `roborepo delivery pr-ready` only when all of these hold",
    "the Validator ended clean",
    "not a pass limit (the soft limit or the hard ceiling);",
    "CI is green at the head commit",
  ]);
  for (const name of ["plan-execute", "plan-review"]) {
    const dir = path.join(repoRoot, "globals/packages/plan-suite", "skills", name);
    for (const file of fs.readdirSync(dir, { recursive: true }).filter((entry) => entry.endsWith(".md"))) {
      assert.ok(!/gh pr checks[^\n]*--watch/.test(fs.readFileSync(path.join(dir, file), "utf8")), `${name}/${file}: waits for CI with roborepo delivery ci, not a command the output guard refuses`);
    }
  }
  assert.ok(!handoffReference.includes("eight-pass cap"), "handoff.md: only a clean pass readies the pull request, under the new pass limits");
  assert.ok(!handoff.includes("`roborepo delivery pr-ready` when the open pull request is a draft"), "plan-execute: a draft is no longer readied regardless of CI");
  // A finished plan merges base and waits for CI before submit; an unfinished one never waits.
  const handOffAt = completion.indexOf("**Complete:** hand off the feature branch first");
  const submitAt = completion.indexOf("**Then submit:** run `roborepo plans submit <plan> --json`");
  assert.ok(handOffAt > 0 && submitAt > handOffAt, "plan-execute: the handoff and CI watch run before submit");
  assert.ok(completion.includes("An unfinished plan never waits on CI"), "plan-execute: an incomplete plan only pushes");
  assert.ok(skill.slice(order[5]).includes("Hand off the feature branch (see Push and hand off the feature branch)"), "plan-execute: review-findings fixes hand the branch off");
  assert.ok(skill.slice(order[5]).includes("then run the Validation Loop over the result"), "plan-execute: fixes made in review mode are validated too");
  includesAll("plan-execute review findings", skill.slice(order[5]), [
    "nothing else is in scope",
    "Do not fix an escalated finding, such as a held requirement, that the user has not answered",
    "A finding marked `fixed in review` is already resolved",
    "Never edit `### Approval`",
    "never run a lifecycle transition in this mode",
    "it needs `/plan-review`",
  ]);

  // Run mode: no check-ins, clear wins decided without asking, queued questions batched at the end.
  includesAll("plan-execute run mode", skill, [
    "Do not stop for milestone, phase, or slice check-ins",
    "Do not ask the user anything during implementation",
    "Never invoke the next command",
    "Decide autonomously when one option is clearly the best and no alternative has a compelling argument for it",
    "two or more options each have a compelling argument",
    "Reversibility alone does not settle it",
    "Always block, never decide",
    "## Decision Log",
    "## Open Questions",
    "every task that depends on it",
    "present every open entry to the user in one batch",
    "the run resumes in this same mode",
    "Launch them on a cheaper model where the harness offers a choice",
    "Never pass `isolation: \"worktree\"`",
    "reports it back instead of choosing",
    "## Not tested",
    // The agent runs what it can before the user is asked, and every entry it leaves says why.
    "Run every check an agent can run before submitting",
    "attempt every `## Not tested` entry",
    "`— Verified by agent <date> at <commit>: <command or method> → <result>`",
    "`Blocked: <exact command> failed with <error>`",
    "`Needs a person: <why an agent cannot>`",
    "Not an entry: a defect",
    "as a bare call, with no pipe, `cd`, or chained command",
    "Never check off a person-only entry on your own judgment",
    "`roborepo plans submit` refuses while an open entry gives no reason or a cleared one has no evidence",
    // Entering the worktree is what stops per-file write prompts: the write-scope hook allows only the
    // checkout the session is in, so the skill must move the session there with one folder grant.
    "## Enter the Worktree",
    "request that access once using the environment's standard mechanism",
    "then make the worktree the session's working directory",
    "Follow repository-local access instructions when they exist",
  ]);
}

// --- plan authority: the worktree's copy is the plan while it is active or in review, and only
// the archive transition ever copies content between checkouts. The portal's side of the rule is
// covered behaviorally by the plan-suite checks. ---
{
  const execute = readSkill("plan-execute");
  const startReference = readPackageFile("plan-suite/skills/plan-execute/references/start-validation.md");
  for (const text of [execute, startReference]) {
    assert.ok(!/mirror|canonical copy|Plan status updates still go|synchronized in the matching plan document/i.test(text), "plan-execute: no instruction to copy plan updates to the primary checkout");
  }
  assert.ok(execute.includes("The plan is never a file on the feature branch"), "plan-execute: plan updates go through the store");
  assert.ok(startReference.includes("never a file on the feature branch"), "plan-execute: start-validation.md keeps the plan on the plans branch");

  const schema = readPackageFile("plan-suite/skills/plan-write/references/plan-schema.md");
  includesAll("plan-schema.md", schema, ["## Plan store", "`roborepo plans save <file.md>`", "`synchronized: false`", "Never write to `repo_plans` directly"]);
  // The entry format every plan skill reads: who may leave an entry open, who may clear it, and how.
  includesAll("plan-schema.md Not tested", schema, [
    "An agent runs every check it can before leaving an entry for the user",
    "`Needs a person: <why an agent cannot>`",
    "`Blocked: <exact command> failed with <error>`",
    "`— Verified by agent <date> at <commit>: <command or method> → <result>`",
    "`— Confirmed by the user <date>: <what they reported>`",
    // A check the user ran clears an entry only when the agent read the result itself.
    "`— Run by the user <date> at <commit>: <command or action> → <what the agent read>`",
    "Never for a check of human judgment",
    "\"No time\" and \"no test exists\" are not reasons",
    "An agent never checks off a person-only entry on its own judgment",
    "An agent never clears an entry without a resolution that names the passing evidence",
    "never grants or infers human approval",
    "`NOT_TESTED_UNEXPLAINED`",
    "`roborepo plans preflight` and the move into `review/` refuse it",
  ]);
  // Checks that need the landed base branch: why they wait, who settles them, and what never waits on them.
  includesAll("plan-schema.md Post-merge checks", schema, [
    "## Post-merge checks",
    "`Needs the merge: <why it cannot run before landing>`",
    "`/plan-close`, after the check passed",
    "`POST_MERGE_CHECK_UNEXPLAINED`",
    "`UNCONFIRMED_POST_MERGE_CHECK`",
    "A check that could run in the worktree does not belong here",
  ]);
  includesAll("plan-execute post-merge checks", execute, ["Never run or clear one here", "never park a check there that could run in the worktree"]);
  includesAll("plan-review post-merge checks", readSkill("plan-review"), ["The walkthrough skips `## Post-merge checks`", "approval never waits on them", "only `/plan-close` clears it"]);
  includesAll("implementation-review post-merge checks", readSkill("implementation-review"), ["An open `## Post-merge checks` entry that explains itself is not missing work"]);
  includesAll("merged-pr-wrapup", readSkill("merged-pr-wrapup"), [
    "Run each command as its own shell call",
    "Run `wrap-up` only once every check is settled",
    "Ask for an explicit yes now, even when the plan or pull request describes it",
    "only when `safeToArchive` is true in both reports and no post-merge check is open",
    "Only on a yes, run the command in its evidence's `closedCommand` alone in its shell call",
    "| `merge-evidence`, any reason, in a `--closed` run |",
    "| `servers` says an agent session \"could not be looked up\" |",
  ]);
  const wrapOrder = ["`roborepo delivery update-main`", "`roborepo delivery post-merge`", "Settle the post-merge checks", "`roborepo plans close`", "`roborepo delivery wrap-up`"]
    .map((text) => readSkill("merged-pr-wrapup").split("# Merged PR Wrap-up")[1].indexOf(text));
  assert.ok(wrapOrder.every((at, i) => at > 0 && (i === 0 || at > wrapOrder[i - 1])), "merged-pr-wrapup: update, commands, checks, close, cleanup, in that order");
  includesAll("quick-change-close", readSkill("quick-change-close"), [
    "what this session said to check or do once the change merged",
    "the pull request description",
    "holds cleanup until it is settled or the user says to skip it",
  ]);
  assert.ok(!schema.includes("Only the user clears an entry"), "plan-schema.md: an agent clears what it can verify");
  includesAll("workflow-validate.md", readPackageFile("plan-suite/skills/plan-write/references/workflow-validate.md"), [
    "`NOT_TESTED_UNEXPLAINED`",
    "`roborepo plans submit` and `plans preflight` refuse the second",
  ]);
  includesAll("feature-verification", readSkill("feature-verification"), ["Run `roborepo browser run --serve` as a bare call"]);
  const write = readSkill("plan-write");
  assert.ok(write.includes("Change a plan only through `roborepo plans save`"), "plan-write: writes through the store, not before editing");

  const close = readSkill("plan-close");
  assert.ok(!close.includes("### 0."), "plan-close: there is one copy, so nothing reconciles copies before the tests");

  const archive = readSkill("plan-archive");
  includesAll("plan-archive", archive, [
    "`roborepo plans archive <plan> --reason <text> --json`",
    "Archiving itself removes no worktree and no branch",
    "`roborepo git worktrees discard-preview <worktree> --scope all --keep-branch --json`",
    "Without a yes, leave both in place",
  ]);
}

// --- plan-review: preflight, base synchronization, the check, fixes, the review packet, and approval ---
{
  const review = readSkill("plan-review");
  assertNoBaseInputLoophole("plan-review", review);
  // The push rules live once, in the reference both skills follow.
  const sharedHandoff = normalize(readPackageFile("plan-suite/skills/plan-execute/references/handoff.md"));
  includesAll("plan-review push", `${review}\n${sharedHandoff}`, [
    "Every review run that commits to the feature branch",
    "push it as it lands (see Push the feature branch)",
    "[`../plan-execute/references/handoff.md`](../plan-execute/references/handoff.md)",
    "require `headRefOid` to equal the feature branch's tip",
    "A CI fix made here is a step 5 fix",
    "A Blocked result keeps `### Result` pending",
    "With no open pull request for the branch, open the draft",
    "`roborepo delivery fetch <remote>`",
    "ended at a clean pass, not at a pass limit. Otherwise leave it a draft",
    "counting Validator passes from 1",
    "An answer to a held requirement ends the hold: update its existing finding and remove its Open Questions entry",
    "never the base branch or any other protected branch",
    "Never force-push",
  ]);
  includesAll("plan-review links the shared feedback rule", review, [
    "[`../plan-execute/references/pr-feedback.md`](../plan-execute/references/pr-feedback.md)",
    "a pull request CI failure that bears on approval gets one `### Verification` line",
  ]);
  // Before asking for approval, the review asks the reviewer about commits it has not seen, or
  // again when the last request did not start, and handles that feedback first.
  includesAll("plan-review requests a review before approval", review, [
    "**Request a review before approval.**",
    "run `roborepo delivery request-review` once in this run",
    "post no further request in this run",
    "the review request's line from step 6, and whether its feedback was handled or has not arrived",
  ]);
  const step6 = review.slice(review.indexOf("### 6. Present the review"));
  assert.ok(step6.indexOf("**Request a review before approval.**") < step6.indexOf("Require CI green at that commit"), "plan-review requests the review before confirming CI");
  assert.ok(step6.indexOf("**Request a review before approval.**") < step6.indexOf("Then ask the human directly for approval"), "plan-review requests the review before asking for approval");
  assert.ok(!/coderabbit/i.test(review), "plan-review names no reviewer");
  // Work delivered without a plan asks for its review the moment the pull request opens: the
  // delivery command makes the request in the run that opens it (delivery-next-check.mjs), and the
  // rule has the agent report the line it prints.
  const deliveryRule = normalize(fs.readFileSync(path.join(repoRoot, "globals/system/rules/shared/09-deliver-finished-work.md"), "utf8"));
  includesAll("delivery rule review request", deliveryRule, [
    "Run `roborepo delivery next` before the first edit, after each commit, and after each push",
    "Report the reviewer and CI lines it prints.",
  ]);
  assert.ok(!/coderabbit/i.test(deliveryRule), "the delivery rule names no reviewer");
  // Searched from `## Workflow` on: the Paired Skills table quotes step 5's heading as an anchor.
  const workflowAt = review.indexOf("## Workflow");
  const order = ["### 1. Confirm implementation is complete", "### 2. Synchronize the base branch", "### 3. Check the work", "### 4. Record the review", "### 5. Fix what has a clear fix", "### 6. Present the review", "#### 6a.", "#### 6b.", "#### 6c."]
    .map((heading) => review.indexOf(heading, workflowAt));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), "plan-review: preflight, sync, check, record, fix, present, then the three outcomes");
  // A finding is fixed in the same session by consequence, not by kind of change; only a choice
  // between alternatives, a requirement change, or an unspecified contract change waits for the human.
  includesAll("plan-review check", review.slice(order[2], order[3]), [
    "A failure is a **base failure** only when that evidence shows the same check failing on the base branch",
    "neither a finding nor a blocker",
    "never an account of the work",
    "loads `implementation-review` and applies its rubric",
    "Each finding carries the rubric's severity and class",
    "`Outside this scope`",
  ]);
  for (const phrase of CONVENTION_CHECK_PHRASES) {
    assert.ok(!review.includes(phrase), `plan-review: the rubric lives in implementation-review, but "${phrase}" is still inline`);
  }
  includesAll("plan-review fixes", review.slice(order[4], order[5]), [
    "Fix every finding classed **fix** in this session, code included",
    "Commit the fix on its own, separate from the plan record",
    "fixed in review (<short commit>)",
    "run another Validator pass over the result",
    "without asking the human",
    "Stop at a clean pass",
    "apart from held ones) or at `/plan-execute`'s pass limits",
    "**Held requirement:**",
    "or that an earlier `/plan-execute` or `/plan-review` run left held and unanswered",
    "Follow Held requirements in [`../plan-execute/references/validation-loop.md`]",
    "it and every finding that depends on it become **escalate** under one Open Questions entry",
    "except a held one (below)",
    "get no fix until the human answers, even when a pass reports them as **fix**, and earn no pass",
    "The loop continues on the rest",
    "Present it as a decision in the review packet",
    "**Hard ceiling:** stop after pass 12. A fix made later, in step 6, starts a new count",
    "after pass 8 or later, another pass runs only when that pass had a `blocking` **fix** finding",
    "the last pass's findings are fixed like any other pass's",
    "that those fixes were not revalidated",
  ]);
  assert.ok(!review.includes("after eight passes"), "plan-review: the fixed eight-pass cap was replaced by pass limits");
  // The packet shows plain outcomes first; commits and evidence detail are offered on request.
  const packet = review.slice(order[5], order[6]);
  const secondLayer = packet.indexOf("The second layer is offered in one line and given when the human asks");
  assert.ok(secondLayer > 0, "plan-review: packet offers a second layer on request");
  includesAll("plan-review packet first layer", packet.slice(0, secondLayer), [
    "`/plan-write`'s `references/completion-report.md`",
    "what the plan is for, in one sentence",
    "the acceptance criteria as a plain checklist of outcomes",
    "each escalated finding as a decision",
  ]);
  includesAll("plan-review packet second layer", packet.slice(secondLayer), [
    "the code and test evidence behind each criterion",
    "each Validator pass's findings",
    "every commit this review made in step 5",
  ]);
  includesAll("plan-review exact-commit approval", packet, ["Then ask the human directly for approval, naming the plan by its title and the exact commit"]);
  const checkerAt = packet.indexOf("Before showing the first layer, run the checker agent");
  assert.ok(checkerAt > secondLayer && checkerAt < packet.indexOf("Then ask the human directly for approval"),
    "plan-review: the checker agent reads the packet before approval is asked");
  includesAll("plan-review", review, [
    "references/resume-review.md",
    "### Result",
    "- Status: pending",
    "- Base commit: <full base commit id>",
    "`roborepo plans preflight <plan> --json`",
    "`roborepo plans submit <plan> --json`",
    "canonical base synchronization command",
    "fast-forwards a stale local base",
    "`/plan-execute` runs the same command when it hands the plan off",
    "never discard work and never pick a side blindly",
    "Never merge the feature branch into the base branch",
    "Do not fix anything while checking. Record every finding first",
    "A long gate does not hold up work that cannot change its result",
    "through the harness's structured question tool where one exists",
    "Say plainly that approval was not requested",
    "Plain checkboxes are enough for findings",
    "- Decision: approved",
    "- Reviewed implementation commit: <full commit id>",
    "- Confirmed by: human",
    "An agent cannot approve, and passing tests are not approval",
    "`roborepo plans approval <plan> --json`",
    "`roborepo plans approve <plan> --commit <full reviewed commit id> --confirmed-by <who>`",
    // Review runs what an agent can and asks the human only for the rest. Whether an entry's reason
    // holds is part of implementation-review's checklist, asserted in its own block.
    "run the check here and clear the entry with its evidence",
    "Retry each `Blocked:` entry once",
    "the checks only the human can make",
    "the commands to allow",
    "never a request to the human",
    "Check a person-only entry off only from the human's explicit answer, quoting it",
    // Open checks are walked through one at a time, never handed over as a list.
    "[references/manual-walkthrough.md](references/manual-walkthrough.md)",
    "Do not hand the human the open checks as a list to work through alone",
    "It never clears a check of human judgment",
    "`roborepo plans reopen <plan> --json`",
    "never returns to `ready/`",
    "Do not invoke either command yourself",
    "`/plan-close` never synchronizes",
    // A base that moved after review or approval is synced without a merge question; a clean merge
    // keeps approval, and only hand-resolved changes go back to the human.
    "Never ask the human whether to merge the base branch in",
    "#### When only the base moved",
    "[references/base-moved.md](references/base-moved.md)",
    "A merge that needed no hand resolution keeps a recorded approval and review Result fresh",
    "A complete review awaiting approval must include step 6's exact-commit approval question",
  ]);
  includesAll("plan-review base moved", readPackageFile("plan-suite/skills/plan-review/references/base-moved.md"), [
    "This holds after the human approved, too.",
    "It also applies when a clean merge already landed but its evidence did not",
    "Bring the base in and renew the evidence without asking first",
    "run a Validator pass scoped to those paths over the merged result",
    "Approval still `fresh`: ask the human nothing",
    "showing only what changed since their approval",
    "The only question this path can ask is that approval",
  ]);
  const resume = readPackageFile("plan-suite/skills/plan-review/references/resume-review.md");
  includesAll("plan-review resume", resume, [
    "roborepo plans approval <plan> --json",
    "already approved",
    "already closed",
    "Approval only",
    "review.baseChangedPaths",
    "approval fresh after the sync",
    "Keep the Result and approval, and ask nothing",
    "Record the existing answer immediately",
    "it does not close, merge, or waive tests",
  ]);
}

// --- plan-promote: commits the move to ready through the transition command ---
{
  const promote = readSkill("plan-promote");
  includesAll("plan-promote", promote, [
    "`roborepo plans promote <plan> --json`",
    "refuses, with the findings and a repair prompt",
    "Never invoke `/plan-execute` yourself",
  ]);
  // The only way a plan gets a case study: dropping this would end them all with no other check failing.
  includesAll("plan-promote marks case studies", promote, [
    "When the session lists `case-study`, set the plan's `case_study` frontmatter",
    "unless the plan already has a `case_study` line",
    "`Case study: write` or `Case study: skip`",
  ]);
}

// --- suite-wide conventions: every plan-suite skill declares its paired skills with the package
// relationship, never prompts to enable a package, and /plan-close repairs agent-resolvable gaps
// before refusing. ---
{
  const suite = ["plan-write", "plan-promote", "plan-execute", "plan-review", "plan-close", "plan-archive"];
  for (const id of suite) {
    const skill = readSkill(id);
    includesAll(`${id} paired skills`, skill, ["## Paired Skills", "| Skill | Relationship | Load when | Contributes |", "the paired-skill rule in Skill Loading", "Never ask the user to enable a package"]);
    for (const phrase of ["Enable it, or skip it", "host's skill/package manager"]) {
      assert.ok(!skill.includes(phrase), `${id}: paired skills no longer run an enable-or-skip check ("${phrase}")`);
    }
    includesAll(`${id} plan naming`, skill, ["Name the plan by its H1 title, with its id in parentheses on first mention only"]);
  }

  // Every plan command reads the one shared completion-report reference before reporting, and the
  // commands that end a stage of work run the checker agent; the short reports self-check.
  const SHARED_REPORT = "`/plan-write`'s `references/completion-report.md`";
  const reportSections = {
    // plan-write ends with its Completion Report, so its section runs to the end of the file.
    "plan-write": ["## Completion Report", null],
    "plan-promote": ["## Completion Result", "## Boundaries"],
    "plan-review": ["## Final Report", "## Boundaries"],
    "plan-close": ["## Final Report", "## Boundaries"],
    "plan-archive": ["## Final Report", "## Boundaries"],
  };
  for (const [id, [startHeading, endHeading]] of Object.entries(reportSections)) {
    const skill = readSkill(id);
    const reportStart = skill.indexOf(startHeading);
    const end = endHeading ? skill.indexOf(endHeading, reportStart) : -1;
    assert.ok(reportStart >= 0, `${id}: has a ${startHeading} section`);
    const report = end > reportStart ? skill.slice(reportStart, end) : skill.slice(reportStart);
    const pointer = id === "plan-write" ? "`references/completion-report.md`" : SHARED_REPORT;
    includesAll(`${id} shared report`, report, [pointer]);
    const check = ["plan-write", "plan-archive"].includes(id) ? "in-session self-check" : "checker agent";
    includesAll(`${id} cold-reader check`, report, [check]);
    assertNoOwnReportWording(id, report);
    includesAll(`${id} report splits what the reader owes`, report, ["Confirm or update"]);
  }
  // The status line, next-step prompt, and record come from `roborepo plans report`, so no command
  // writes its own headline wording, next-command snippet, or Record lines for title, id, path, or
  // lifecycle.
  function assertNoOwnReportWording(id, report) {
    for (const phrase of ["**Headline", "Headline:", "Submitted for review:", "Still active:", "Paste this instruction", "the next command is",
      "The last row is the next command", "- Lifecycle:", '- Plan: "<title>"', "```text"]) {
      assert.ok(!report.includes(phrase), `${id}: report carries its own wording ("${phrase}")`);
    }
  }
  for (const id of ["javascript-typescript", "technical-writing"]) {
    includesAll(`${id} paired skills`, readSkill(id), ["| Skill | Relationship | Load when | Contributes |", "the paired-skill rule in Skill Loading", "Never ask the user to enable a package"]);
  }
  includesAll("plan-write lists the shared report reference", readSkill("plan-write"), [
    "Before the completion report, read `references/completion-report.md`",
  ]);
  const executeReport = readPackageFile("plan-suite/skills/plan-execute/references/final-report.md");
  includesAll("plan-execute final report asks only for what an agent cannot do", executeReport, [
    "Only open `## Not tested` entries appear here",
    "**Checks only you can make:**",
    "**Commands to allow:**",
  ]);
  includesAll("plan-execute final report builds on the shared reference", executeReport, [
    `read ${SHARED_REPORT}`,
    "This command runs the checker agent before delivering",
    "## Decisions worth knowing",
    "## Exceptions",
    "## Confirm or update",
  ]);
  assertNoOwnReportWording("plan-execute final-report.md", executeReport);
  // The whole skill, not only its report section: a workflow step can carry a prompt of its own.
  assert.ok(!readSkill("plan-promote").includes("show the `/plan-execute` instruction"), "plan-promote: no hand-written start prompt");
  for (const phrase of ["the next user command", "report that the plan awaits `/plan-review`", "that `/plan-review` should run again"]) {
    assert.ok(!readSkill("plan-execute").includes(phrase), `plan-execute: the next step comes from the report command ("${phrase}")`);
  }
  const closeSkill = readSkill("plan-close");
  const handOff = closeSkill.slice(closeSkill.indexOf("### 11. Hand off to dependent follow-up plans"), closeSkill.indexOf("### 12. Write the case study", closeSkill.indexOf("## Workflow")));
  assert.ok(!/`\/plan-(promote|execute|review) <path>`/.test(handOff), "plan-close: the follow-up prompt comes from the report command, not the skill");
  includesAll("plan-close hand-off uses the report command", handOff, ["`roborepo plans report`", "Check the other prerequisites"]);
  // A superseded or abandoned plan is still in review, so only the --next option gives it the archive prompt.
  includesAll("plan-close archive verdicts take the archive prompt from the report command", closeSkill, ["`--outcome not-done --next plan-archive`"]);
  includesAll("plan-close verdict table names --next", readPackageFile("plan-suite/skills/plan-close/references/verdict.md"), ["`--next plan-archive`"]);

  const shared = readPackageFile("plan-suite/skills/plan-write/references/completion-report.md");
  // The report prints text only, so the instructions never ask for its JSON.
  assert.ok(!shared.includes("--json"), "shared completion report: the report command runs without --json");
  includesAll("shared completion report", shared, [
    "roborepo plans report <plan> --command <plan-command>",
    "Copy the status line, next steps, and record unchanged",
    "| Status line |", "| Plan summary |", "| Terms (skip if familiar) |", "| What changed |",
    "| Needs you |", "| Confirm or update |", "| Next step |", "| Record |",
    "Allow at most two rewrites, then deliver",
    "**In-session self-check.**",
    "| `/plan-promote`, `/plan-execute`, `/plan-review`, `/plan-close` | Checker agent |",
    "| `/plan-write`, `/plan-archive` | In-session self-check |",
    "Give it only the drafted report",
    "gains a line under Terms",
    "## `next_action`",
  ]);
  // The plan report holds its whole shape: the always-loaded rules carry only an outline of it.
  includesAll("shared completion report states its own shape", shared, [
    "Skip empty sections, and open each one after the status line with a labelled rule",
    "✅ it reached its goal; 🟡 it is done and waits only on the reader's decision; ⛔ it did not reach its goal",
  ]);
  for (const sentence of [
    "Under the status line, after a blank line, goes the needs-you line: `Needs you: <n>`, the number of items under Needs you, or `Needs you: nothing`. When the command printed a line there, add ` · needs you: <n>`, or ` · needs you: nothing`, to its end.",
    "Confirm or update lists its items as `Label: value`; they never block the next step and are not counted.",
  ]) {
    assert.ok(shared.includes(sentence), `the shared completion report states: ${sentence}`);
  }
  for (const phrase of ["whether or not any general output rules are enabled", "self-contained wins", "A change visible in an interface comes with a screenshot"]) {
    assert.ok(!shared.includes(phrase), `shared completion report no longer says "${phrase}"`);
  }

  const close = readSkill("plan-close");
  const order = ["### 1. Run the tests", "### 3. Check the plan against the code", "### 5. Confirm `## Not tested` is clear", "### 6. Confirm a fresh human approval", "### 7. Confirm the work landed", "### 8. Settle the post-merge checks", "### 9. Close", "### 10. Wrap up the worktree and branches", "### 11. Hand off to dependent follow-up plans", "### 12. Write the case study"]
    // Search from the workflow: the Paired Skills table above it quotes step headings as Load when anchors.
    .map((heading) => close.indexOf(heading, close.indexOf("## Workflow")));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), "plan-close: tests, verdict, Not tested, approval, landed, post-merge checks, close, wrap-up, follow-ups, then the case study, in that order");
  const caseStudyStep = close.slice(order.at(-1), close.indexOf("## Refusal and blocker reporting"));
  includesAll("plan-close case study step", caseStudyStep, [
    "Only when the session lists `case-study`",
    "nothing here blocks or undoes that",
    "has `case_study: skip` | The plan is marked for no case study",
    "does not have `case_study: write`",
    "`roborepo case-study where <plan-id> --json`",
    "`roborepo scratch <scratch>`, with the `scratch` name `where` printed",
    "`roborepo case-study save <plan-id> <folder>/case-study.md --json`",
  ]);
  includesAll("plan-close retry reaches the case study", close.slice(close.indexOf("### Idempotent retries"), close.indexOf("## Paired Skills")), ["continue to steps 11 and 12"]);
  includesAll("plan-close reports the case study", close.slice(close.indexOf("## Final Report")), ["any refused save with its `reason` and the draft's path", "\"Save the case study\"", "None of these goes under Needs you"]);
  includesAll("case-study skill, called from plan-close", readPackageFile("case-study-pack/skills/case-study/SKILL.md"), [
    "## Called from `/plan-close`",
    "**Ask nothing.**",
    "**Never read the destination project.**",
    "`roborepo case-study save <plan-id> <scratch folder>/case-study.md --json`",
    "**Return only the outcome,**",
  ]);
  for (const phrase of [
    "Close from the store's review/ folder",
    "### Idempotent retries",
    "Do not rerun tests, seek another approval, edit the plan, or make another closure commit",
    "`- Absorbing commit: <full commit id>`",
    "the absorbing commit is still in the selected base branch's first-parent history",
    "A verified commit is reused instead of scanning base history again",
    "after the recorded landing is never covered by it",
    "verifies the recorded absorbing commit itself",
    "single post-merge action",
    "continue independent agent-resolvable work",
    "Prefer the repository's canonical CI command over a broad",
    "release-only or",
    "availability of optional tools or environment fixtures is not a closure prerequisite",
    "The work must be in the base branch, including after a squash or rebase merge",
    "first-parent commits",
    "landed: unconfirmed",
    "UNCONFIRMED_NOT_TESTED",
    "canonical landed check",
    "`roborepo plans approval <plan> --json`",
    "`roborepo plans close <plan> --json`",
    "the `/plan-archive` prompt",
    "never as passed",
    "add a missing regression test",
    "rerun the affected checks",
    "This step only confirms",
    "refuse, list them, and send the user to `/plan-review`",
    "Never run a check, check off an entry, or remove one here",
    "roborepo delivery update-main <remote> --base <base> --json",
    "roborepo delivery wrap-up --plan <id> --remote <remote> --base <base> --json",
    "Load `merged-pr-wrapup` now",
    "roborepo delivery post-merge --plan <id> --remote <remote> --base <base> --json",
    "Run this as its own shell call, before any other check",
    "While any entry is open, refuse: name each one",
    "check off a `## Post-merge checks` entry without evidence, or remove one without the user's decision",
    "Untracked leftovers move to a scratch folder",
    "tracked edits that never reached the base keep the",
    "never undoes the durable closure",
    "branch retirement an earlier removal left pending",
    "Skip this step for an archived or refused plan",
    "## Refusal and blocker reporting",
    "report every issue explicitly",
    "the exact plan entry",
    "user-visible behavior",
    "expected and observed outcome",
    "Would you like help resolving any of these issues?",
  ]) {
    assert.ok(close.toLowerCase().includes(phrase.toLowerCase()), `plan-close: SKILL.md missing "${phrase}"`);
  }
}

// --- implementation-review: the one rubric, and the callers that use it ---
{
  const rubric = readSkill("implementation-review");
  assertNoBaseInputLoophole("implementation-review", rubric);
  assert.ok(rubric.includes(BASE_FAILURE_EVIDENCE), "implementation-review: a base failure needs the same check failing on base");
  includesAll("implementation-review", rubric, [
    ...CONVENTION_CHECK_PHRASES,
    ...OUTSIDE_SCOPE_PHRASES,
    ...RISK_CHECKPOINT_PHRASES,
    "a check an agent can run is run, not listed",
    "A reason that does not hold is a `fix` finding",
    "A comment the diff adds that only restates the code | `fix`",
    "| `blocking` |", "| `actionable` |", "| `note` |",
    "| `fix` |", "| `escalate` |", "| `base` |",
    "Size never decides the class",
    "Generic cleanup advice is not a finding",
    "A silent pass is indistinguishable from a skipped one",
    "Functionality gaps", "Naming and intuitiveness", "Project-pattern conformance",
  ]);
  for (const id of ["plan-execute", "plan-review", "plan-close"]) {
    const skill = readSkill(id);
    assert.ok(skill.includes("`implementation-review`"), `${id}: references implementation-review`);
    for (const phrase of [...CONVENTION_CHECK_PHRASES, "## Risk Checkpoints", "database schema and migrations"]) {
      assert.ok(!skill.includes(phrase), `${id}: "${phrase}" belongs to implementation-review`);
    }
  }
  includesAll("plan-close review", readSkill("plan-close"), [
    // After a clean base merge this prose is the only check that the merged result passed.
    "a `### Verification` line must name the tip or a later commit with a passing gate run or green pull request CI",
    "A clean merge of base before the pull request merged never makes it stale",
    "Then run `implementation-review` over the plan-owned implementation",
    "makes the plan incomplete at the verdict",
    "`test-harness` decides which checks those are",
  ]);
}

// --- plan-suite-init confirms the worktree root once, and reconnects without asking ---
// This gate has no executable code path, so these phrases are its only enforcement.
{
  includesAll("plan-suite-init", readSkill("plan-suite-init"), [
    "~/.worktrees",
    "wait for the user to confirm or override",
    "This is asked once per repository",
    "Leave out `--worktree-root` when the branch already exists",
    "roborepo plans config namespaces <file.json> --json",
  ]);
  assert.ok(!readSkill("plan-suite-init").includes("run `roborepo update` from this repository"), "plan-suite-init: Codex needs no per-repo update after init");
}

// --- every lifecycle `requires` row loads Always or at a named step of its skill, and the Load
// first line agrees with the table. An agent can argue its way out of a subject-matter condition
// ("the plan proposes tests"); it cannot argue with "Always" or with the step it is in. ---

// `##`–`####` headings of a SKILL.md, each with the text it owns up to the next heading of the same
// or a higher level. Lines inside fenced code blocks are not headings: plan-review's review record
// template carries `## Review` lines that belong to the template, not to the skill.
function skillSections(body) {
  const lines = body.split("\n");
  const headings = [];
  // The open fence's marker; a fence closes only on the same character at least as long, so a ```
  // line inside a ~~~ block stays fenced.
  let openFence = null;
  lines.forEach((line, index) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence && !openFence) openFence = fence;
    else if (fence && fence[0] === openFence[0] && fence.length >= openFence.length) openFence = null;
    const match = !openFence && !fence && /^(#{2,4}) \S/.exec(line);
    if (match) headings.push({ heading: line.trim(), level: match[1].length, index });
  });
  return headings.map((section, i) => {
    const end = headings.slice(i + 1).find((later) => later.level <= section.level)?.index ?? lines.length;
    return { ...section, text: lines.slice(section.index + 1, end).join("\n") };
  });
}

const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

// Findings for one raw SKILL.md body. A row is anchored when its `Load when` quotes a heading of the
// same skill in backticks, hashes included. The section right after `## Paired Skills` opens with a
// `Load first` line naming the Always rows plus any row anchored to that section itself (plan-write
// anchors its rows to its Create, Revise, or Sync section); every other anchored section names its
// skill in its own text.
function pairedLoadFindings(body) {
  const sections = skillSections(body);
  const byHeading = new Map(sections.map((section) => [section.heading, section]));
  const tableAt = sections.findIndex((section) => section.heading === "## Paired Skills");
  const firstSection = tableAt < 0 ? undefined : sections.slice(tableAt + 1).find((section) => section.level === 2);
  const findings = [];
  const loadFirst = [];
  for (const row of (pairedSkillRows(body) || []).filter((candidate) => candidate.relationship === "requires")) {
    if (isAlwaysCondition(row.when)) {
      loadFirst.push(row.skill);
      continue;
    }
    const anchor = backticked(row.when).find((name) => byHeading.has(name));
    if (!anchor) {
      findings.push(`\`${row.skill}\`: Load when is neither Always nor anchored to a heading of this skill`);
    } else if (anchor === firstSection?.heading) {
      loadFirst.push(row.skill);
    } else if (!backticked(byHeading.get(anchor).text).includes(row.skill)) {
      findings.push(`\`${row.skill}\`: anchored to \`${anchor}\`, which does not name it`);
    }
  }
  const firstLine = firstSection?.text.split("\n").find((line) => line.trim()) ?? "";
  const named = /^Load first\b/.test(firstLine) ? backticked(firstLine) : null;
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (named === null && loadFirst.length) {
    findings.push(`${firstSection?.heading ?? "the section after ## Paired Skills"} does not open with a Load first line`);
  } else if (named !== null && !same(named, loadFirst)) {
    findings.push(`Load first line names ${named.join(", ") || "nothing"}; the table loads first ${loadFirst.join(", ") || "nothing"}`);
  }
  return findings;
}

{
  const table = (rows) => [
    "## Paired Skills",
    "",
    "| Skill | Relationship | Load when | Contributes |",
    "| --- | --- | --- | --- |",
    ...rows.map(([skill, when]) => `| \`${skill}\` | requires | ${when} | x |`),
    "",
  ].join("\n");
  const anchoredFix = "## Workflow\n\nLoad first: `a`.\n\n### 5. Fix\n\nLoad `b` before editing prose.\n";
  const fixture = (rows, rest = anchoredFix) => `# Skill\n\n${table(rows)}\n${rest}`;
  const valid = [["a", "**Always**: every run"], ["b", "At `### 5. Fix`, when a fix edits prose"]];
  const unanchored = (skill) => `\`${skill}\`: Load when is neither Always nor anchored to a heading of this skill`;

  assert.deepEqual(pairedLoadFindings(fixture(valid)), [], "a valid fixture has no findings");
  assert.deepEqual(pairedLoadFindings(fixture([["a", "**Always**"], ["c", "The plan proposes tests"]], "## Workflow\n\nLoad first: `a`.\n")),
    [unanchored("c")], "an unanchored row is a finding");
  assert.deepEqual(pairedLoadFindings(fixture(valid, anchoredFix.replace("Load first: `a`.", "Load first: nothing."))),
    ["Load first line names nothing; the table loads first a"], "a name missing from the Load first line is a finding");
  assert.deepEqual(pairedLoadFindings(fixture([["a", "**Always**"], ["b", "At `### 6. Missing`"]])),
    [unanchored("b")], "an anchor naming no heading is a finding");
  assert.deepEqual(pairedLoadFindings(fixture(valid, anchoredFix.replace("Load `b`", "Load it"))),
    ["`b`: anchored to `### 5. Fix`, which does not name it"], "an anchored section that does not name its skill is a finding");
  assert.deepEqual(pairedLoadFindings(fixture(valid, anchoredFix.replace("Load first: `a`.\n\n", ""))),
    ["## Workflow does not open with a Load first line"], "a missing Load first line is a finding");
  assert.deepEqual(pairedLoadFindings(fixture([["a", "**Always**"], ["b", "At `## Fenced`"]], `${anchoredFix}\n\`\`\`text\n## Fenced\n\`b\`\n\`\`\`\n`)),
    [unanchored("b")], "a heading inside a fenced block is not an anchor");
  assert.deepEqual(pairedLoadFindings(fixture([["a", "**Always**"], ["b", "At `## Fenced`"]], `${anchoredFix}\n~~~text\n\`\`\`\n## Fenced\n\`b\`\n~~~\n`)),
    [unanchored("b")], "a ``` line inside a ~~~ block does not close it");
  // plan-write's shape: rows anchored to the section that holds the Load first line.
  assert.deepEqual(pairedLoadFindings(fixture([["a", "Create or Revise, under `## Modes`"]], "## Modes\n\nLoad first, for Create or Revise: `a`.\n")),
    [], "a row anchored to the first section is named by its Load first line");

  for (const id of ["plan-write", "plan-promote", "plan-execute", "plan-review", "plan-close", "plan-archive"]) {
    const body = fs.readFileSync(path.join(repoRoot, "globals/packages", PLAN_SUITE_PACKAGE, "skills", id, "SKILL.md"), "utf8");
    assert.deepEqual(pairedLoadFindings(body), [], `${id}: required paired skills must load Always or at a named step`);
  }
}

// --- package.config.json loads and validates through the real catalog ---
const catalog = loadPackageCatalog({ includeUnavailable: true });
validatePackageCatalog(catalog);

const byId = new Map(catalog.map((pkg) => [pkg.id, pkg]));
assert.ok(byId.has(PLAN_SUITE_PACKAGE), `catalog missing package: ${PLAN_SUITE_PACKAGE}`);
assert.deepEqual(byId.get(PLAN_SUITE_PACKAGE).requires, ["technical-writing", "implementation-review", "test-harness", "code-style", "feature-verification", "response-output", "merged-pr-wrapup"], `${PLAN_SUITE_PACKAGE} requires`);
assert.deepEqual(byId.get(PLAN_SUITE_PACKAGE).recommends, ["case-study-pack"], `${PLAN_SUITE_PACKAGE} recommends only the case-study skill`);
assert.deepEqual(byId.get("technical-writing").recommends, ["code-style", "test-harness"], "technical-writing recommends");
assert.deepEqual(byId.get("implementation-review").recommends, ["code-style"], "implementation-review recommends");
assert.deepEqual(byId.get("javascript-typescript").requires, ["code-style"], "javascript-typescript requires");
assert.deepEqual(byId.get("javascript-typescript").recommends || [], [], "javascript-typescript recommends nothing");
assert.deepEqual(byId.get("react").requires, ["javascript-typescript", "code-style"], "react requires");
assert.ok(!byId.has("session-close"), "session-close is archived, out of the catalog");
const review = byId.get("implementation-review");
assert.equal(review.selectable, false, "implementation-review is dependency-only");
assert.equal(review.presentation.visibility, "dependency", "implementation-review has no Config row");
assert.ok(!review.resources.some((r) => r.type === "slash-command" || (r.entrypoints || []).length), "implementation-review has no slash command");
for (const id of ["plan-suite-init", "plan-write", "plan-promote", "plan-execute", "plan-review", "plan-close", "plan-archive"]) {
  assert.ok(!byId.has(id), `${id} is a skill of ${PLAN_SUITE_PACKAGE}, not a package of its own`);
}
assert.deepEqual(
  byId.get(PLAN_SUITE_PACKAGE).resources.filter((r) => r.type === "skill").map((r) => r.id),
  ["plan-suite-init", "plan-write", "plan-promote", "plan-execute", "plan-review", "plan-close", "plan-archive"],
  `${PLAN_SUITE_PACKAGE} lists its skills in lifecycle order`,
);
for (const [id, { risk }] of Object.entries(SKILLS)) {
  const skillResource = byId.get(PLAN_SUITE_PACKAGE).resources.find((r) => r.type === "skill" && r.id === id);
  assert.ok(skillResource, `${PLAN_SUITE_PACKAGE}: package.config.json has no ${id} skill resource`);
  assert.equal(skillResource.invocation, "manual", `${id}: skill resource should be manually invoked`);
  assert.equal(skillResource.risk, risk, `${id} should be risk: ${risk}`);
}
assert.ok(byId.get(PLAN_SUITE_PACKAGE).resources.some((r) => r.type === "rules" && r.source === "rules.md"), `${PLAN_SUITE_PACKAGE} carries its always-loaded rules`);
// Rules only plan sessions need load with the plan skills, not in every session.
{
  const alwaysLoaded = fs.readFileSync(path.join(repoRoot, "globals/packages", PLAN_SUITE_PACKAGE, "rules.md"), "utf8");
  for (const heading of ["Code Outlives Plans", "Plan Records Stay Plan-Specific", "Plans Change Through the CLI"]) {
    assert.ok(!alwaysLoaded.includes(`## ${heading}`), `${heading} is not an always-loaded rule`);
  }
  const planSchema = readPackageFile("plan-suite/skills/plan-write/references/plan-schema.md");
  includesAll("plan schema holds the plan-only rules", planSchema, [
    "## Code outlives plans",
    "never cite a plan file, plan id, phase, milestone, or plan decision",
    "never add plan files to a code branch",
    "Two cases stay in the plan",
  ]);
  for (const [name, text] of [
    ["plan-execute", readSkill("plan-execute")],
    ["plan-review", readSkill("plan-review")],
    ["the Validator instructions", readPackageFile("plan-suite/skills/plan-execute/references/validation-loop.md")],
  ]) {
    assert.ok(text.includes("\"Code outlives plans\" in `/plan-write`'s"), `${name} points at Code outlives plans`);
  }
}

// --- generated slash commands exist for every harness and point at the right SKILL.md ---
const slashNames = new Set(loadSlashCommandPlan().commands.map((c) => c.name));
for (const id of Object.keys(SKILLS)) assert.ok(slashNames.has(id), `missing slash command: ${id}`);

for (const harness of ["claude", "codex"]) {
  for (const id of Object.keys(SKILLS)) {
    const generatedPath = path.join(repoRoot, "generated/packages", PLAN_SUITE_PACKAGE, harness, "commands", `${id}.md`);
    assert.ok(fs.existsSync(generatedPath), `missing generated command: ${generatedPath}`);
    const body = fs.readFileSync(generatedPath, "utf8");
    assert.ok(body.includes(`/${harness === "claude" ? ".claude" : ".codex"}/skills/${id}/SKILL.md`),
      `${generatedPath} does not reference the correct SKILL.md read path`);
  }
}

// --- package validation via the real CLI ---
{
  const result = spawnSync(process.execPath, [cli, "package", "validate", PLAN_SUITE_PACKAGE], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0, `roborepo package validate ${PLAN_SUITE_PACKAGE} failed: ${result.stderr}\n${result.stdout}`);
}

console.log("ok: plan-suite command skills: discoverability, frontmatter, generated commands, and boundaries");
