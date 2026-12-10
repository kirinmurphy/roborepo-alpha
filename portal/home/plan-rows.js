import { portalFillSlots as fill, portalMiddleEllipsis, portalTpl as tpl } from "/portal/shared/api.js";
import { planCompletion } from "/portal/plans/plan-completion.js";
import { pullRequestStatus } from "./pull-request-status.js";

// What a matched plan hands the shared checkout row (buildRootSection's `identity`): the plans glyph,
// and the title, completion, pull request, and next action in place of the branch label. Everything else on the
// row — Git warning, port, Links, worktree dropdown — still comes from the checkout. Once the worktree
// has merged, a Close action says so itself, so the row drops its merged badge.
export function matchedPlanIdentity(plan, checkout, { nextAction = null, onOpenPlan, onCopyPrompt } = {}) {
  const node = tpl("tpl-plan-identity");
  // Close is only offered once review approved finished work, so the done badge beside it adds nothing.
  const closes = nextAction?.command === "plan-close";
  node.append(planItem(plan, onOpenPlan, { showCompletion: !closes }));
  const closesMerged = closes && checkout.worktreeState === "landed";
  const controls = node.querySelector("[data-slot=controls]");
  if (checkout.pullRequest) controls.append(pullRequestStatus(checkout.pullRequest));
  if (nextAction) controls.append(nextActionButton(plan, nextAction, { merged: closesMerged, onCopyPrompt }));
  return { glyph: "plans", label: "Plan", node, hideWorktreeBadge: closesMerged };
}

// The command the Plans card leads with (Promote, Start, Review, Close); clicking copies its prompt.
function nextActionButton(plan, action, { merged, onCopyPrompt }) {
  const button = fill(tpl("tpl-plan-next-action"), { label: action.label });
  button.title = merged ? `Merged — copy the /${action.command} prompt` : `Copy the /${action.command} prompt`;
  button.addEventListener("click", () => onCopyPrompt?.(plan, action.command));
  return button;
}

// A plan Home could not pair with any checkout. The badge says why, and it is not a lifecycle state:
// "no worktree" when the plan names none (a fact about association, not progress: the ring already
// says how far along it is); otherwise the server's `worktreeState` says
// whether the named worktree is unlisted, gone, contested, or cannot be determined.
const WORKTREE_BADGES = {
  unlisted: { text: "worktree not listed", title: (name) => `Worktree "${name}" exists, but Runtime does not list it` },
  missing: { text: "worktree missing", title: (name) => `No worktree named "${name}" exists in this repo` },
  ambiguous: { text: "worktree ambiguous", title: (name) => `Worktree "${name}" is claimed by another active plan or matches more than one checkout` },
  unknown: { text: "worktree status unknown", title: (name) => `Home cannot tell whether worktree "${name}" is running` },
};

export function unmatchedPlanRow(plan, onOpenPlan) {
  const row = tpl("tpl-plan-row");
  const worktreeBadge = plan.worktree && (WORKTREE_BADGES[plan.worktreeState] || WORKTREE_BADGES.unknown);
  const badge = worktreeBadge
    ? { text: worktreeBadge.text, title: worktreeBadge.title(plan.worktree) }
    : { text: "no worktree", title: "This plan names no worktree" };
  const badgeNode = fill(tpl("tpl-plan-match-badge"), { badge: badge.text });
  badgeNode.title = badge.title;
  row.querySelector("[data-slot=identity]").append(planItem(plan, onOpenPlan), badgeNode);
  return row;
}

// Long plan titles are middle-truncated; the tooltip keeps the full title.
const PLAN_TITLE_MAX_LENGTH = 70;

// One active plan with its completion ring (or done badge). Its title opens the read-only plan
// drawer. The row's own worktree badge already says when the plan's worktree has merged, so the
// completion here stays about tasks.
export function planItem(plan, onOpenPlan, { showCompletion = true } = {}) {
  const title = portalMiddleEllipsis(plan.title, PLAN_TITLE_MAX_LENGTH);
  const node = fill(tpl("tpl-plan-item"), { title });
  const button = node.querySelector("[data-slot=title]");
  if (title !== plan.title) button.title = plan.title;
  button.addEventListener("click", () => onOpenPlan?.(plan));
  const controls = node.querySelector("[data-slot=controls]");
  const completion = showCompletion && planCompletion(plan);
  if (completion) controls.append(completion);
  return node;
}
