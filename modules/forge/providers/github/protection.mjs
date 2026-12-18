// Branch protection status for one repository: reads what GitHub applies to the plans branch and
// the default branch, compares it with the managed policy, and creates or updates only the
// rulesets RoboRepo manages. Nothing here edits or deletes a ruleset RoboRepo did not create. This
// is the GitHub provider's `branch-protection` capability; callers reach it through
// modules/forge/protection.mjs, which picks the repo's provider.
import { forgeTargetForRepositoryId } from "../../repository-id.mjs";
import { UNSUPPORTED_PROTECTION_HEADLINE, emptyProtectionReport } from "../../protection-report.mjs";
import { GitHubError, githubClient } from "./client.mjs";
import {
  MANAGED_PREFIX, MERGE_POLICY_KEY, PLANS_BRANCH, PLANS_SAFE_RULE_TYPES,
  bypassNoWider, managedRulesets, ruleAtLeastAsStrict, rulesetBody, rulesetDrift, sameTarget,
} from "./protection-policy.mjs";

// States whose exit code is 0: the branches are protected, whoever owns the rulesets.
export const PROTECTED_STATES = new Set(["protected", "unmanaged"]);
// States a `roborepo protect` run can repair.
const REPAIRABLE_STATES = new Set(["unmanaged", "missing", "drifted"]);

// What GitHub answers when a repository's plan does not include rulesets (a private repository on
// a free plan). Rerunning cannot fix it, so it reads as `unsupported` rather than `unavailable`.
const RULESETS_REFUSED = { status: 403, message: /upgrade to github|make this repository public/i };

export const MANUAL_STEPS = [
  `On the ${PLANS_BRANCH} branch: block deletion, block force pushes, and require linear history. Add no other rule there (no required reviews, status checks, or signed commits), or plan saves will be refused.`,
  "On the default branch: block deletion and force pushes for everyone, admins included.",
  "On the default branch: require a pull request with 1 approval (including approval of the last push) and passing CI checks, with a bypass for repo admins only.",
];

// `target` is `{ repositoryId, cwd, timeoutMs, env }` (`env` as for a gh call). Always resolves to a report; a failure to read
// GitHub is a state (`unavailable` or `unsupported`), not an exception.
export async function readProtection(target) {
  const resolved = resolveTarget(target);
  if (resolved.report) return resolved.report;
  try {
    return assessProtection(await readSnapshot(resolved));
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    return failureReport(resolved.repo, error);
  }
}

// Runs one action (`protect`, `skip`, or `unskip`) and reads the state again afterwards. The
// result lists the changes that went through, and `refusal` says why the action stopped early or
// made none; a refusal partway keeps the earlier changes. `onPlanned` receives
// the changes before the first write, so a caller can show them first.
export async function applyProtection(target, { action = "protect", onPlanned = () => {} } = {}) {
  const resolved = resolveTarget(target);
  const before = await readProtection(target);
  const planned = planChanges(before, action);
  if (planned.refusal || planned.changes.length === 0) return { before, changes: [], refusal: planned.refusal, report: before };
  onPlanned(planned.changes, before);
  const applied = [];
  let refusal = null;
  for (const change of planned.changes) {
    try {
      if (change.action === "create") await resolved.client.createRuleset(resolved.context, resolved.repo, change.body);
      else await resolved.client.updateRuleset(resolved.context, resolved.repo, change.rulesetId, change.body);
      applied.push(change);
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      refusal = `GitHub refused to ${change.action} ${change.name}: ${error.message}`;
      break;
    }
  }
  return { before, changes: applied, refusal, report: await readProtection(target) };
}

function resolveTarget({ repositoryId, cwd = process.cwd(), timeoutMs, env } = {}) {
  const parsed = forgeTargetForRepositoryId(repositoryId);
  if (!parsed) return { report: unsupportedReport(null, "this repo has no GitHub remote") };
  if (parsed.host !== githubClient.host) return { report: unsupportedReport(parsed.repo, `${parsed.host} is not GitHub`) };
  return { client: githubClient, repo: parsed.repo, context: { cwd, timeoutMs, ...(env ? { env } : {}) } };
}

async function readSnapshot({ client, context, repo }) {
  const [repository, login] = await settleAll([client.repository(context, repo), client.login(context)]);
  const defaultBranch = repository.default_branch;
  const [plansRules, mainRules, listed, checks, plansClassic] = await settleAll([
    client.branchRules(context, repo, PLANS_BRANCH),
    client.branchRules(context, repo, defaultBranch),
    client.rulesets(context, repo),
    readChecks(client, context, repo, defaultBranch),
    classicProtection(client, context, repo, PLANS_BRANCH),
  ]);
  // Only repository rulesets are read in full; one set by an organization is reported by name.
  const rulesets = await settleAll(listed.map((entry) => (
    entry.source_type === "Repository" ? client.ruleset(context, repo, entry.id) : entry
  )));
  return {
    repo, defaultBranch, login, admin: repository.permissions?.admin === true,
    plansRules, mainRules, rulesets, checks, plansClassic,
  };
}

// Classic branch protection lives outside rulesets, so the effective-rules read never shows it.
// 404 means the branch has none, or the account cannot administer the repo and so cannot see it;
// a 403 with the upgrade message is a plan that offers no branch protection. Either way there is
// nothing readable to report. GitHub also answers rate limits with 403, so any other error, that
// one included, makes the whole read `unavailable` rather than hiding a conflict.
async function classicProtection(client, context, repo, branch) {
  try {
    return await client.branchProtection(context, repo, branch);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.kind !== "http") throw error;
    if (error.status === 404) return null;
    if (error.status === RULESETS_REFUSED.status && RULESETS_REFUSED.message.test(error.message)) return null;
    throw error;
  }
}

// The classic settings that refuse the plain fast-forward push of unsigned commits a plan save
// makes, keyed by their field in GitHub's answer. Force-push, deletion, and linear-history settings
// never refuse one.
const CLASSIC_REFUSING_SETTINGS = [
  ["required_pull_request_reviews", "require a pull request before merging", (value) => Boolean(value)],
  ["required_status_checks", "require status checks to pass", (value) => Boolean(value)],
  ["restrictions", "restrict who can push", (value) => Boolean(value)],
  ["required_signatures", "require signed commits", (value) => value?.enabled === true],
  ["lock_branch", "lock branch", (value) => value?.enabled === true],
];

function classicConflicts(protection) {
  if (!protection) return [];
  return CLASSIC_REFUSING_SETTINGS.filter(([field, , refuses]) => refuses(protection[field])).map(([field, label]) => ({
    source: "branch-protection", rule: field, rulesetId: null, ruleset: null,
    detail: `The ${PLANS_BRANCH} branch's branch protection setting "${label}" will refuse plan saves. Turn it off in the repo's branch protection settings for ${PLANS_BRANCH}.`,
  }));
}

// Like Promise.all, but waits for every request before rejecting with the first failure. A read
// that gave up early would leave its sibling `gh` processes running after the report is returned.
async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return results.map((result) => result.value);
}

// What the required checks are chosen from: the workflows that count (`workflows`: those whose file
// on the default branch names the `pull_request` event, plus code scanning's default setup), the
// job names read from their pull-request runs (`jobs`, null when none was found), and whether
// Actions is turned off (`actionsOff`). The files are read first because only those can count; one
// whose text is missing counts, since that is no evidence its CI is gone. The client reads a 404
// from the workflow list as Actions turned off, which is the same as having no successful run to
// read job names from. Any other HTTP error (rate limit, 5xx), from any read, makes the whole read
// `unavailable`: reading it as "no run" or "no workflows" would drop the required checks, and a
// `protect` run would then loosen the merge ruleset.
async function readChecks(client, context, repo, defaultBranch) {
  const workflowFiles = await client.workflowFiles(context, repo, defaultBranch);
  const counted = [];
  // One request at a time, so a failed read leaves no other `gh` request running.
  for (const { path, sha } of workflowFiles) {
    const text = await client.workflowText(context, repo, sha);
    if (text === null || namesPullRequestEvent(text)) counted.push(path);
  }
  return client.pullRequestCheckJobs(context, repo, counted);
}

// Whether a workflow's text has the whole word `pull_request` outside comment lines. GitHub starts
// a workflow only for events its file names, so one without the word never starts for this event.
// The word can also appear only in a job condition; that file counts too, which keeps its checks
// rather than drop live ones. `pull_request_target` is another event and does not match: job names
// are read only from `pull_request` runs.
function namesPullRequestEvent(text) {
  return text.split(/[\r\n]+/).some((line) => !line.trimStart().startsWith("#") && /\bpull_request\b/.test(line));
}

const isManaged = (ruleset) => ruleset.source_type === "Repository" && String(ruleset.name).startsWith(MANAGED_PREFIX);

// Maps what GitHub returned to a state and the detail behind it. Pure: every input is in
// `snapshot`, so the mapping is the same for the command, doctor, and the portal.
export function assessProtection(snapshot) {
  const { repo, defaultBranch, login, admin, plansRules, mainRules, rulesets, checks } = snapshot;
  const managed = new Map(rulesets.filter(isManaged).map((ruleset) => [ruleset.name, ruleset]));
  const { requiredChecks, checksSource, checksReason } = chooseRequiredChecks(checks, managed);
  // GitHub returns bypass lists only to accounts that can manage the ruleset.
  const bypassVisible = rulesets.filter((ruleset) => ruleset.source_type === "Repository").every((ruleset) => Array.isArray(ruleset.bypass_actors));

  const byId = new Map(rulesets.map((ruleset) => [ruleset.id, ruleset]));
  // Whether the ruleset supplying an effective rule lets no one bypass it whom the policy would not.
  // An organization ruleset, or one whose bypass list GitHub hides from this account, cannot be
  // checked; its rule counts, as it did before bypass lists were compared.
  const supplierBypassFits = (rule, policy) => {
    const supplier = byId.get(rule.ruleset_id);
    if (!supplier || !Array.isArray(supplier.bypass_actors)) return true;
    return bypassNoWider(supplier.bypass_actors, policy.bypass_actors);
  };

  const managedPolicies = managedRulesets({ requiredChecks });
  const policies = managedPolicies.map((policy) => {
    const ruleset = managed.get(policy.name);
    const base = {
      key: policy.key, name: policy.name, branch: policy.branch === "plans" ? PLANS_BRANCH : defaultBranch,
      rulesetId: ruleset?.id ?? null, risk: policy.risk,
    };
    if (policy.key === MERGE_POLICY_KEY && ruleset?.enforcement === "disabled") {
      return describedPolicy({ ...base, status: "skipped", missingRules: [], drift: [] });
    }
    const effective = policy.branch === "plans" ? plansRules : mainRules;
    if (ruleset) {
      const drift = rulesetDrift(ruleset, policy, { defaultBranch, bypassVisible });
      // A managed ruleset that was disabled or lost a rule leaves that rule off its branch, which
      // is `missing` (shown to everyone), not only drift. A rule that still applies with other
      // parameters, such as a renamed CI check, is drift alone.
      const missingRules = policy.rules.filter((wanted) => !effective.some((rule) => rule.type === wanted.type)).map((rule) => rule.type);
      return describedPolicy({ ...base, status: drift.length ? "drifted" : "ok", missingRules, drift });
    }
    // With no managed ruleset, a policy rule is missing unless some other ruleset applies it at
    // least as strictly, to no wider bypass list than the policy's: a hand-made integrity ruleset
    // that admins can bypass does not protect the branch "for everyone, admins included".
    const strict = (wanted) => effective.filter((rule) => ruleAtLeastAsStrict(rule, wanted));
    const missingRules = policy.rules.filter((wanted) => !strict(wanted).some((rule) => supplierBypassFits(rule, policy))).map((rule) => rule.type);
    const widerBypass = policy.rules.filter((wanted) => missingRules.includes(wanted.type) && strict(wanted).length > 0).map((rule) => rule.type);
    // Rules met only by a ruleset whose bypass list this account cannot read (an organization
    // ruleset, or one GitHub hides): they apply, but who may bypass them is unknown.
    const readBypass = (rule) => {
      const supplier = byId.get(rule.ruleset_id);
      return !!supplier && supplier.source_type === "Repository" && Array.isArray(supplier.bypass_actors) && bypassNoWider(supplier.bypass_actors, policy.bypass_actors);
    };
    const unreadBypass = policy.rules.filter((wanted) => !missingRules.includes(wanted.type) && !strict(wanted).some(readBypass)).map((rule) => rule.type);
    return describedPolicy({ ...base, status: "absent", missingRules, widerBypass, unreadBypass, drift: [] });
  });

  // What the next `protect` would write over each drifted managed ruleset, by name.
  const drifted = new Set(policies.filter((policy) => policy.status === "drifted").map((policy) => policy.name));
  const pendingBodies = new Map(managedPolicies.filter((policy) => drifted.has(policy.name)).map((policy) => [policy.name, rulesetBody(policy, "active")]));

  const names = new Map(rulesets.map((ruleset) => [ruleset.id, ruleset.name]));
  const conflicts = plansRules.filter((rule) => !PLANS_SAFE_RULE_TYPES.has(rule.type)).map((rule) => {
    const ruleset = names.get(rule.ruleset_id) || rule.ruleset_source || "an unnamed ruleset";
    return {
      source: "ruleset", rule: rule.type, rulesetId: rule.ruleset_id ?? null, ruleset,
      detail: `Rule ${rule.type} from ruleset ${ruleset} reaches the ${PLANS_BRANCH} branch and will refuse plan saves. Exclude that branch from the ruleset.`,
    };
  }).concat(classicConflicts(snapshot.plansClassic));

  const state = conflicts.length ? "conflicting"
    : policies.some((policy) => policy.missingRules.length) ? "missing"
      : policies.some((policy) => policy.status === "drifted") ? "drifted"
        : policies.some((policy) => policy.status === "absent") ? "unmanaged"
          : "protected";

  return {
    state, headline: STATE_HEADLINES[state], reason: null, repository: repo, defaultBranch, login, admin, bypassVisible,
    // Whether every rule that protects the branches comes from a ruleset whose bypass list was read.
    bypassVerified: bypassVisible && !policies.some((policy) => policy.unreadBypass?.length),
    policies, conflicts,
    requiredChecks, checksSource, checksReason,
    handMade: handMadeRulesets(rulesets, { defaultBranch, bypassVisible, pendingBodies }),
  };
}

// The checks the merge policy requires, where they came from (`checksSource`: `pull-requests`,
// `kept`, or `none`), and why when they were not read from runs (`checksReason`). With no workflow
// that counts (no workflow file on the default branch names the `pull_request` event, and no code
// scanning default setup) there is no pull-request CI, so nothing is required and an existing
// managed merge ruleset's checks are dropped (`no-workflows`): no `pull_request` run can supply
// them any more. CI that runs only on `push` or `pull_request_target` may still report on a pull
// request; requiring it takes a hand-made ruleset. With workflows that count but no passing job to
// read names from (runs aged out or all jobs skipped: `no-runs`; Actions turned off:
// `actions-off`), an existing managed merge ruleset keeps the checks it already requires, so a
// quiet repo never loses its CI gate on the next `protect`; without one, nothing is required.
function chooseRequiredChecks(checks, managed) {
  if (checks.workflows.length === 0) return { requiredChecks: [], checksSource: "none", checksReason: "no-workflows" };
  if (checks.jobs) return { requiredChecks: checks.jobs, checksSource: "pull-requests", checksReason: null };
  const checksReason = checks.actionsOff ? "actions-off" : "no-runs";
  const merge = managed.get(`${MANAGED_PREFIX}main-merge`);
  const statusRule = (merge?.rules || []).find((rule) => rule.type === "required_status_checks");
  const kept = (statusRule?.parameters?.required_status_checks || []).map((check) => check.context);
  return { requiredChecks: kept, checksSource: kept.length > 0 ? "kept" : "none", checksReason };
}

// One sentence per state, shared by the command and the portal panel.
const STATE_HEADLINES = {
  protected: "Both branches match the RoboRepo policy.",
  unmanaged: "Both branches are protected, but by hand-made rulesets rather than RoboRepo's.",
  missing: "Part of the policy does not apply yet.",
  drifted: "A RoboRepo ruleset no longer matches the policy.",
  conflicting: "A rule on the plans branch will refuse plan saves.",
  unavailable: "GitHub could not be read.",
  unsupported: UNSUPPORTED_PROTECTION_HEADLINE,
};

function describedPolicy(policy) {
  const detail = policy.status === "skipped" ? "skipped (turned off for this repo)"
    : policy.status === "ok" ? "matches the policy"
      : policy.status === "drifted" ? `differs from the policy: ${policy.drift.join("; ")}`
        : policy.widerBypass?.length > 0 ? `not created; missing ${policy.missingRules.join(", ")} (hand-made rulesets apply ${policy.widerBypass.join(", ")}, but let more people bypass ${policy.widerBypass.length === 1 ? "it" : "them"})`
        : policy.missingRules.length > 0 ? `not created; missing ${policy.missingRules.join(", ")}`
          : "not created; hand-made rulesets apply its rules";
  return { ...policy, detail };
}

// Each ruleset RoboRepo does not manage, and whether the active managed rulesets make it
// redundant: exactly the same branches (includes and excludes on both sides), every one of its
// rules applied at least as strictly, and no one able to bypass the managed rule who could not
// bypass this one. Only then is deleting it safe. A managed ruleset has to cover a rule both as it is
// and as the next `protect` will leave it (`pendingBodies`), or following the advice and then running
// `protect` would leave neither ruleset applying the rule. GitHub hides bypass lists from accounts
// that cannot manage rulesets, and a hidden list proves nothing, so no ruleset is called covered then.
function handMadeRulesets(rulesets, { defaultBranch, bypassVisible, pendingBodies }) {
  const activeManaged = rulesets.filter((ruleset) => isManaged(ruleset) && ruleset.enforcement === "active");
  return rulesets.filter((ruleset) => !isManaged(ruleset)).map((ruleset) => {
    const base = { id: ruleset.id, name: ruleset.name };
    if (ruleset.source_type !== "Repository") return { ...base, source: "organization", covered: false, note: "set by the organization" };
    if (ruleset.enforcement !== "active") return { ...base, source: "repository", covered: false, note: `not enforced (${ruleset.enforcement})` };
    const covers = (peer, rule) => sameTarget(ruleset, peer.conditions?.ref_name?.include, defaultBranch)
      && sameTarget(peer, ruleset.conditions?.ref_name?.include, defaultBranch)
      && (!bypassVisible || bypassNoWider(peer.bypass_actors, ruleset.bypass_actors))
      && (peer.rules || []).some((managedRule) => ruleAtLeastAsStrict(managedRule, rule));
    const uncovered = (ruleset.rules || []).filter((rule) => !activeManaged.some((peer) => (
      covers(peer, rule) && covers(pendingBodies.get(peer.name) || peer, rule)
    )));
    if (uncovered.length > 0) {
      return { ...base, source: "repository", covered: false, note: `still needed for: ${[...new Set(uncovered.map((rule) => rule.type))].join(", ")}` };
    }
    return bypassVisible
      ? { ...base, source: "repository", covered: true, note: "covered by the managed rulesets; safe to delete" }
      : { ...base, source: "repository", covered: false, note: "its rules are covered, but this account cannot see who may bypass them; a repo admin can confirm it is safe to delete" };
  });
}

// The writes one action needs, from a report alone. Only managed rulesets are ever named here.
export function planChanges(report, action) {
  if (!["protect", "skip", "unskip"].includes(action)) throw new Error(`Unknown protection action: ${JSON.stringify(action)}`);
  const none = (refusal) => ({ changes: [], refusal });
  if (["unsupported", "unavailable", "conflicting"].includes(report.state)) return none(`nothing was changed while the state is ${report.state}`);
  if (action === "protect" && !REPAIRABLE_STATES.has(report.state)) return none(null);
  if (!report.admin) return none(`signed in to GitHub as ${report.login}, who is not an admin of ${report.repository}; a repo admin must run roborepo protect`);

  const policyBodies = new Map(managedRulesets({ requiredChecks: report.requiredChecks }).map((policy) => [policy.key, policy]));
  const change = (policy, enforcement) => {
    const body = rulesetBody(policyBodies.get(policy.key), enforcement);
    return policy.rulesetId === null
      ? { action: "create", name: policy.name, enforcement, body }
      : { action: "update", name: policy.name, enforcement, rulesetId: policy.rulesetId, body };
  };
  if (action === "protect") {
    return { changes: report.policies.filter((policy) => ["absent", "drifted"].includes(policy.status)).map((policy) => change(policy, "active")), refusal: null };
  }
  const merge = report.policies.find((policy) => policy.key === MERGE_POLICY_KEY);
  if (action === "skip") return { changes: merge.status === "skipped" ? [] : [change(merge, "disabled")], refusal: null };
  return { changes: merge.status === "ok" ? [] : [change(merge, "active")], refusal: null };
}

function unsupportedReport(repo, reason) {
  return { ...emptyReport(repo, "unsupported"), reason, manualSteps: MANUAL_STEPS };
}

function failureReport(repo, error) {
  if (error.kind === "http" && error.status === RULESETS_REFUSED.status && RULESETS_REFUSED.message.test(error.message)) {
    return unsupportedReport(repo, `GitHub does not offer rulesets for this repo: ${error.message}`);
  }
  const reason = error.kind === "http" ? `GitHub answered ${error.status}: ${error.message}` : error.message;
  return { ...emptyReport(repo, "unavailable"), reason };
}

const emptyReport = (repo, state) => emptyProtectionReport({ repo, state, headline: STATE_HEADLINES[state] });
