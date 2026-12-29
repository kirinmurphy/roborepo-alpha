// `roborepo plans report`: the parts of a plan command's closing report that have a checkable
// answer, read from the plan store and Git rather than from what the agent remembers. The status
// line says whether the named command reached its goal; the next steps are the prompts the Plans
// page copies for the same plan; the record names what no other line carries. Read-only.
import { buildPrompt } from "./index.mjs";
import { git, linkedWorktreeNamed } from "./plan-git.mjs";
import { planLanding } from "./landing-gate.mjs";
import { approvalFreshness } from "./review-gates.mjs";
import { providerForRepositoryId } from "../forge/registry.mjs";
import { RESERVED_PLANS_BRANCH } from "../repositories/worktree-inventory.mjs";
import { reviewBadges as readReviewBadges } from "../delivery/review-requests.mjs";
import { STATUS_MARKS, hasStagePrefix, markedSessionTitle } from "./session-title.mjs";

// Each plan command's goal and the words for reaching it or not. `stays` adds the folder the plan
// is actually in to the failure wording.
const COMMAND_OUTCOMES = {
  "plan-write": { goal: () => true, done: "Saved", failed: "Not saved", stays: false },
  "plan-promote": { goal: ({ lifecycle }) => lifecycle === "ready", done: "Ready", failed: "Not promoted", stays: true },
  "plan-execute": { goal: ({ lifecycle }) => lifecycle === "review", done: "Ready for review", failed: "Not ready for review", stays: true },
  "plan-review": { goal: ({ approval }) => approval?.state === "fresh", done: "Approved", failed: "Review not complete", stays: false },
  "plan-close": { goal: ({ lifecycle }) => lifecycle === "completed", done: "Closed", failed: "Not closed", stays: true },
  "plan-archive": { goal: ({ lifecycle }) => lifecycle === "archived", done: "Archived", failed: "Not archived", stays: true },
};

export const REPORT_COMMANDS = Object.keys(COMMAND_OUTCOMES);
export const REPORT_OUTCOMES = ["done", "not-done"];
// Next steps a command can ask for in place of the ones the plan's folder gives. `/plan-close`
// uses `plan-archive` when it finds a plan superseded or abandoned: the plan is still in review,
// but its next step is archiving it.
export const REPORT_NEXT = ["plan-archive"];

// `primary` is the code repository's main checkout, `record` the plan's snapshot record, and
// `snapshot` the repository snapshot it came from (for the plans that depend on it).
// `repositoryName` is the name the Plans page shows for the repo, so prompts match its copies.
// `session`, given only when the caller named a harness, asks for the session's marked title too:
// `{ renames, currentTitle }`, where `renames` says the harness lets the agent rename its session.
// `reviewBadges` reads a checkout's reviewer badges; tests pass their own.
export async function reportLines({
  primary, snapshot, record, repositoryName, command, outcome = "done", base = "main", next = null,
  session = null, reviewBadges = readReviewBadges,
}) {
  const { plan } = record;
  const needsApproval = command === "plan-review" || plan.lifecycle === "review";
  const approval = needsApproval ? approvalFreshness({ primary, record, base }) : null;
  const status = statusFor({ plan, command, outcome, approval });
  const { steps: nextSteps, waiting } = next
    ? { steps: requestedSteps(record, next, repositoryName), waiting: [] }
    : await nextStepsFor({ primary, snapshot, record, approval, base, repositoryName, command, outcome });
  const recordLines = [];
  // A link to the plan's file on the Git host, when the repo has one; the link carries the path.
  // Without one, the path is shown only when no prompt already names it.
  const docUrl = planDocUrl(record);
  if (docUrl) recordLines.push(`Plan doc: ${docUrl}`);
  else if (!nextSteps.some((step) => step.planId === plan.id && step.planPath === plan.relativePath)) recordLines.push(`Path: ${plan.relativePath}`);
  // The reserved plans worktree never implements a plan, so a plan naming it has no branch to show.
  const worktree = linkedWorktreeNamed(primary, plan.worktree);
  if (worktree?.branch && !worktree.reserved) recordLines.push(`Branch: ${worktree.branch}`);
  const result = {
    statusLine: status.text,
    nextSteps: nextSteps.map(({ label, prompt }) => ({ label, prompt })),
    record: [...recordLines, ...waiting],
  };
  if (session) {
    const { title, badgesUnreadReason } = await sessionTitleFor({ session, mark: status.mark, worktree, reviewBadges });
    result.sessionTitle = title;
    result.badgesUnreadReason = badgesUnreadReason;
  }
  return result;
}

// The session title carrying this report's mark, then the badges of reviewers that reviewed the
// plan's open pull request; null when the harness cannot rename the session or the current title is
// not a stage title (one the user wrote, or none). `badgesUnreadReason` says why the Git host was
// unavailable, so the title may lack a badge it should carry; null when the badges were read or not
// needed. Badges are read from the plan's worktree, never from the directory the report runs in,
// which is usually the primary checkout.
async function sessionTitleFor({ session, mark, worktree, reviewBadges }) {
  if (!session.renames || !hasStagePrefix(session.currentTitle)) return { title: null, badgesUnreadReason: null };
  const { badges, unreadReason } = worktree && !worktree.reserved ? await reviewBadges(worktree.path) : { badges: [], unreadReason: null };
  return { title: markedSessionTitle(session.currentTitle, mark, badges), badgesUnreadReason: unreadReason };
}

function statusFor({ plan, command, outcome, approval }) {
  const spec = COMMAND_OUTCOMES[command];
  const name = `"${plan.title}"${plan.id ? ` (${plan.id})` : ""}`;
  // The status line stops at the plan's name; the folder goes on its own line under it, where the
  // report adds the needs-you count. The blank line keeps them apart when rendered as Markdown.
  const line = (mark, words, folder) => ({
    mark: STATUS_MARKS[mark],
    text: `**${STATUS_MARKS[mark]} ${words}: ${name}**${folder ? `\n\nStays in ${folder}` : ""}`,
  });
  const failed = () => line("failed", spec.failed, spec.stays ? folderName(plan.lifecycle) : null);
  // --outcome not-done can only lower a status: every case below that is not already a failure
  // becomes the command's failure wording.
  if (outcome === "not-done") return failed();
  // A save succeeds in any folder, including a correction to a closed or archived plan.
  if (command === "plan-write") return line("done", spec.done);
  if (plan.lifecycle === "completed" && command !== "plan-close") return line("done", "Already closed");
  if (plan.lifecycle === "archived" && command !== "plan-archive") return line("failed", "Already archived");
  if (spec.goal({ lifecycle: plan.lifecycle, approval })) return line("done", spec.done);
  if (awaitsApprovalHere({ plan, command, outcome, approval })) return line("waiting", "Awaiting your approval");
  return failed();
}

// `/plan-review` finished its review and is asking for approval in the same run: the review is
// fresh, the approval is not, and the plan is still open.
function awaitsApprovalHere({ plan, command, outcome, approval }) {
  return command === "plan-review" && outcome !== "not-done"
    && !["completed", "archived"].includes(plan.lifecycle)
    && approval?.state !== "fresh" && approval?.review?.state === "fresh";
}

// The plan file's page on the plans branch, the store's one copy; null for a repo whose host no
// forge provider serves, a `local:` repo with no host at all, or a file the remote branch does not
// hold yet (a move whose push was refused stays local, and a link to it would lead nowhere).
function planDocUrl(record) {
  const target = providerForRepositoryId(record.repository?.repositoryId);
  if (!target?.provider) return null;
  const published = git(record.repository.root, ["cat-file", "-e", `refs/remotes/origin/${RESERVED_PLANS_BRANCH}:${record.plan.relativePath}`]);
  if (!published.ok) return null;
  return target.provider.adapters.repository.fileUrl(target, RESERVED_PLANS_BRANCH, record.plan.relativePath);
}

// A plan directly under plans/ has no lifecycle folder; it is named by where it sits.
function folderName(lifecycle) {
  return lifecycle === "unclassified" ? "plans/" : lifecycle;
}

// The prompts for what comes next, each carrying the plan it names so the record can tell whether
// a prompt already shows this plan's path. `waiting` holds record lines for dependents of a closed
// plan that cannot start yet.
async function nextStepsFor({ primary, snapshot, record, approval, base, repositoryName, command, outcome }) {
  const { plan } = record;
  if (plan.lifecycle === "completed") return await dependentSteps({ primary, snapshot, plan, base, repositoryName });
  // A promotion that held the plan back did not make it ready, whatever folder it is in, so the
  // next step is another promotion rather than execution.
  if (command === "plan-promote" && outcome === "not-done" && plan.lifecycle !== "archived") {
    return { steps: [stepFor(record, repositoryName)("plan-promote")], waiting: [] };
  }
  // The run that wrote this report is asking for approval, so the reader answers it here rather
  // than running /plan-review again; what follows their approval is closing the plan.
  if (awaitsApprovalHere({ plan, command, outcome, approval })) {
    return { steps: [stepFor(record, repositoryName)("plan-close", "after you approve here and merge the pull request")], waiting: [] };
  }
  return { steps: stepsByFolder(record, approval, repositoryName, await landedForClose({ primary, record, approval, base })), waiting: [] };
}

// A dependent gets a prompt only once nothing else holds it: every other plan it depends on is
// completed and it has no blocker. The rest are named in the record with what they wait on.
async function dependentSteps({ primary, snapshot, plan, base, repositoryName }) {
  const completed = new Set(snapshot.plans.filter((other) => other.plan.lifecycle === "completed").map((other) => other.plan.id));
  const steps = [];
  const waiting = [];
  for (const other of snapshot.plans) {
    if (!other.plan.dependencies.includes(plan.id) || ["completed", "archived"].includes(other.plan.lifecycle)) continue;
    const name = `"${other.plan.title}"${other.plan.id ? ` (${other.plan.id})` : ""}`;
    const holds = [
      ...other.plan.dependencies.filter((id) => id !== plan.id && !completed.has(id)),
      ...(other.plan.blockers || []),
    ];
    if (holds.length) {
      waiting.push(`Waiting: ${name}, on ${holds.join(", ")}`);
      continue;
    }
    const otherApproval = other.plan.lifecycle === "review" ? approvalFreshness({ primary, record: other, base }) : null;
    const otherLanded = await landedForClose({ primary, record: other, approval: otherApproval, base });
    for (const step of stepsByFolder(other, otherApproval, repositoryName, otherLanded)) {
      steps.push({ ...step, label: `for ${name}, which depended on this plan${step.label ? `, ${step.label}` : ""}` });
    }
  }
  return { steps, waiting };
}

// A plan already completed or archived cannot be archived, so it gets no step.
function requestedSteps(record, next, repositoryName) {
  if (["completed", "archived"].includes(record.plan.lifecycle)) return [];
  return [stepFor(record, repositoryName)(next)];
}

function stepFor(record, repositoryName) {
  const { plan } = record;
  const named = repositoryName ? { ...record, repository: { ...record.repository, name: repositoryName } } : record;
  return (command, label = null) => ({ label, prompt: buildPrompt(command, [named]), planId: plan.id, planPath: plan.relativePath });
}

// Whether an approved plan in review has already landed, so its close needs no merge first. Only an
// approved plan is closed next, so only then is the landing check worth its Git reads; a check that
// cannot answer counts as not landed, which keeps the merge reminder.
async function landedForClose({ primary, record, approval, base }) {
  if (record.plan.lifecycle !== "review" || approval?.state !== "fresh") return false;
  try {
    return (await planLanding({ primary, record, base })).landed === true;
  } catch {
    return false;
  }
}

function stepsByFolder(record, approval, repositoryName, landed = false) {
  const { plan } = record;
  const step = stepFor(record, repositoryName);
  if (plan.lifecycle === "backlog") return [step("plan-promote")];
  if (plan.lifecycle === "ready" || plan.lifecycle === "active") return [step("plan-execute")];
  if (plan.lifecycle === "review") {
    if (approval?.state === "fresh") return [step("plan-close", landed ? null : "after you merge the pull request")];
    if (plan.qa.openFindings > 0) {
      return [step("plan-review", "to continue the review"), step("plan-execute", "to fix the open findings in a separate session")];
    }
    return [step("plan-review")];
  }
  return [];
}
