import { portalFillSlots as fill, portalTpl as tpl } from "/portal/shared/api.js";

const CHECKS = {
  pending: { icon: "dot", label: "CI running" },
  success: { icon: "check", label: "CI passed" },
  failure: { icon: "close", label: "CI failed" },
};

// One badge holding two links: the branch's pull request, with its state as the icon, and its CI
// result, which opens the checks. No CI mark appears until a check has reported.
export function pullRequestStatus({ number, title, url, checksUrl, state, checks }) {
  const label = `Pull request #${number}, ${state}: ${title}`;
  const node = fill(tpl("tpl-pull-request-status"), {
    link: { href: url, title: label, "aria-label": label, "data-state": state },
    "state-icon": { name: `pull-request-${state}` },
  });
  const result = CHECKS[checks];
  if (!result) return node;
  fill(node, {
    checks: { href: checksUrl, title: result.label, "aria-label": `${result.label} for pull request #${number}`, "data-state": checks },
    "checks-icon": { name: result.icon },
  });
  node.querySelector("[data-slot=checks]").hidden = false;
  return node;
}
