// Codex keeps a command that matches an `allow` prefix rule inside its sandbox even when the agent
// asks to run it escalated, and raises no approval for it (measured on Codex 0.175.0 with a profile
// that denies any reads). A command that must write outside the open folder therefore gets no allow
// rule: its escalation request then reaches RoboRepo's approval hook
// (globals/harnesses/codex/hooks/permission-check.mjs).

// Behaviors the hook approves on an escalation request, after checking the command's words, the
// repository it runs in, and Codex's trust list. The hook carries its own copy of this list, because it
// loads code only from the hook snapshot, which does not hold scripts/harnesses/; codex-guarded-approval-check.mjs keeps the two equal.
export const CODEX_HOOK_APPROVED_BEHAVIORS = Object.freeze(["plan-store-commands", "plan-lifecycle", "guarded-delivery"]);

// Behaviors whose allow rule would stop an escalation reaching the user or the hook: `git push` (the
// hook approves a push the push guard verified) and raw `git add` / `git commit` (only the user
// approves those outside the sandbox). Sandboxed, each still runs without a prompt.
const ESCALATION_KEPT = Object.freeze(["push-code", "commit-code"]);

// Whether Codex's rules file leaves out the allow rule of this behavior. Ask and deny rules still
// render: they only make Codex more careful.
export function codexOmitsAllowRule(behaviorId) {
  return CODEX_HOOK_APPROVED_BEHAVIORS.includes(behaviorId) || ESCALATION_KEPT.includes(behaviorId);
}
