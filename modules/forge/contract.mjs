// Capability vocabulary and manifest validation shared by every forge provider (a Git host with an
// API: GitHub today). Modeled on the harness provider contract (scripts/harnesses/contract.mjs):
// a provider declares data in its manifest and the capabilities it implements, and each capability
// names the adapter group and methods it must supply. A provider missing one is refused at load,
// rather than failing when a caller first reaches the method.

export const FORGE_CAPABILITIES = Object.freeze(["repository", "agent-identity", "branch-protection", "pull-requests"]);

export const FORGE_CAPABILITY_REQUIRED_METHODS = Object.freeze({
  // parseRemote(url) -> { host, repo } for a remote URL on one of the provider's hosts, else null.
  // repository(context, repo) -> the host's record of the repo.
  // fileUrl({ host, repo }, ref, filePath) -> the web page showing one file at a branch or commit.
  // defaultBranchFiles(cwd, repo, { env, timeoutMs }) -> { branch, truncated, files: { <path>: { sha,
  // mode } } }: every file on the default branch as the host lists it, `sha` being the Git blob id and
  // `mode` Git's file mode ("100644", "120000" for a link). `repo` is `<host>/<owner>/<name>`;
  // `truncated` says the host left files out.
  repository: { group: "repository", methods: ["parseRemote", "repository", "fileUrl", "defaultBranchFiles"] },
  // The bot account agents act as on this provider, and the guided setup that creates it.
  // readRepoAccess(bot, repo, botLogin, { userAdmin, host }) gets the repo's host, since one provider
  // may serve several. The group also carries `setupOnlyWarnings`, a Set of finding ids.
  "agent-identity": {
    group: "agentIdentity",
    methods: [
      // Reading (status, doctor, portal).
      "readStoredLogin", "credentialsFile", "agentEnv", "userEnv", "readAccount", "readLogin", "accountProblems",
      "readRepoAccess", "localFileProblems", "authorIdentity", "ownerMessage", "guide",
      // Setup.
      "accountLogin", "accountId", "invite", "acceptInvitation", "storeToken", "installToken", "moveStoredToken",
      "refreshLocalFiles", "writeAuthor", "createAccountLines", "userSignInRefusal",
    ],
  },
  "branch-protection": { group: "branchProtection", methods: ["readProtection", "applyProtection"] },
  // readProtection(target) and applyProtection(target, { action }) resolve to the report shape in
  // protection-report.mjs; `manualSteps` (data) lists what a person sets up by hand.
  // Pull request calls take `repo` as `<host>/<owner>/<name>`. Pull requests and check runs keep
  // gh's field names as the shared shape: { number, headRefName, headRefOid, baseRefName,
  // isCrossRepository, state ("OPEN"), url, author, body } and { id, headBranch, headSha, status,
  // conclusion, url, attempt }, where `author` is the login that opened the pull request, `body` is
  // its description as findPullRequests reads it, and `attempt` counts the run's attempts from 1.
  // readConversation(cwd, repo, number) -> { createdAt, commits: [{ oid, committedAt }], comments:
  // [{ author, body, createdAt, viewerDidAuthor }], reviews: [{ author, commit, submittedAt }] },
  // where `viewerDidAuthor` says the identity the call ran as wrote the comment and a review's
  // `commit` is the oid it was submitted on. comment(cwd, repo, number, body) posts a conversation comment.
  // After a merge: findMergedPullRequests(cwd, repo, branch) -> the merged pull requests whose head
  // is `branch`, newest first, each with `mergeCommit: { oid }` and `mergedAt` added to the shape
  // above and `state` "MERGED"; commitCheckRuns(cwd, repo, sha) -> the check runs for one commit,
  // in the run shape above plus `name`; deleteBranch(cwd, repo, branch, { expectedOid }) ->
  // "deleted", "already-gone" when the host has no such branch, or "moved" when `expectedOid` is
  // given and the branch no longer points at it. With `expectedOid` the check and the delete are one
  // atomic step on the host, so a push after the caller's check is never deleted.
  // branchStatuses(cwd, repo, branches, { env, timeoutMs }) -> a Map from each branch that has a pull
  // request to the one that describes it (the open one, else the newest): { number, title, url,
  // checksUrl, state: "draft" | "open" | "closed" | "merged", checks: "pending" | "success" |
  // "failure" | null, updatedAt, closedAt }, where null checks means none has reported; the times are
  // ISO, and closedAt is null while the pull request is open.
  // headReference(cwd, repo, number, { env, timeoutMs }) -> { reference, commit }: the ref under which
  // the host keeps a pull request's head commit after its branch is deleted (GitHub:
  // "refs/pull/<number>/head"), which Git can fetch, and the commit it serves there; null when the host
  // keeps none.
  // findPullRequests(cwd, repo, branch, { env, timeoutMs }) reads as the account `env` signs in.
  // CI at one commit. pullRequestChecks(cwd, repo, number, { env, timeoutMs }) -> { state: "OPEN" |
  // "CLOSED" | "MERGED", head, base (branch name), mergeable: "mergeable" | "conflicting" | "unknown",
  // checks }, read in one answer so the checks and the commit describe the same moment.
  // commitChecks(cwd, repo, sha) -> the same check list for any commit. A check is { name, workflow,
  // event, outcome: "succeeded" | "skipped" | "failed" | "running", conclusion (the host's own word,
  // lowercase, null while running), url, runId, jobId, startedAt }, with null for what a check
  // posted from outside the host's CI does not have. One check can be listed more than once.
  // jobLog(cwd, repo, jobId) -> one finished job's output as plain text, ending at its last error when
  // it marks one; untrusted text. stoppedJobs(cwd, repo, runId) -> { timedOut, noMachine }: the ids
  // of the run's jobs the host stopped at their time limit, and of those it gave up on because no
  // machine was free. A host may conclude either no differently from a cancel; a job a person or a
  // newer push stopped is in neither list.
  // runJobs(cwd, repo, runId) -> the jobs of the run's latest attempt, [{ name, outcome, started }],
  // with `outcome` as in a check; `started` is false when the host never gave the job a machine.
  // reviewThreads(cwd, repo, number, { env, timeoutMs }) -> { author, threads: [{ id, url, path,
  // line, resolved, comments: [remark] }], reviews: [remark], comments: [remark] }: the pull
  // request's author and everything said on it, unfiltered. A remark is { id, author, association,
  // viewerDidAuthor, body, createdAt, url }, oldest first, `association` being the author's
  // standing in the repo ("OWNER", "MEMBER", "COLLABORATOR", or any other word).
  // reviewThread(cwd, repo, threadId, { env, timeoutMs }) -> { id, number, repo: "<owner>/<name>"
  // (lowercase), resolved } for the review thread `threadId` names, or null when it names no thread.
  // replyToThread(cwd, repo, threadId, body, { env, timeoutMs }) -> { url } of the new comment, and
  // resolveThread(cwd, repo, threadId, { env, timeoutMs }) -> { resolved: true }, each made as the
  // account `env` signs in.
  // createPullRequest(cwd, repo, { head, base, title, body, draft }) -> { number, url } of the pull
  // request it opens from the branch `head`, already on the host, into `base`.
  "pull-requests": {
    group: "pullRequests",
    methods: [
      "repositoryUrl", "pullRequestUrl", "checkRunUrl", "repositoryInfo", "findPullRequests", "checkRun", "editBody", "markReady",
      "rerunFailedChecks", "readConversation", "comment", "findMergedPullRequests", "commitCheckRuns", "deleteBranch",
      "branchStatuses", "pullRequestChecks", "commitChecks", "jobLog", "stoppedJobs", "runJobs", "reviewThreads",
      "reviewThread", "replyToThread", "resolveThread", "createPullRequest", "headReference",
    ],
  },
});

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

const nonEmptyString = (value) => typeof value === "string" && value.trim() !== "";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function stringList(errors, label, value, pattern) {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${label} must be a non-empty array`);
    return;
  }
  for (const entry of value) {
    if (!nonEmptyString(entry) || (pattern && !pattern.test(entry))) errors.push(`${label} has an invalid entry: ${JSON.stringify(entry)}`);
  }
}

// Structural checks only. Returns the list of problems; empty means valid.
export function validateForgeManifest(manifest) {
  const errors = [];
  if (!isObject(manifest)) return ["manifest must be an object"];
  if (!nonEmptyString(manifest.id) || !ID_PATTERN.test(manifest.id)) errors.push("id must be a lowercase identifier");
  if (!nonEmptyString(manifest.displayName)) errors.push("displayName must be a non-empty string");
  stringList(errors, "hosts", manifest.hosts, HOST_PATTERN);
  if (!Array.isArray(manifest.capabilities)) {
    errors.push("capabilities must be an array");
  } else {
    for (const capability of manifest.capabilities) {
      if (!FORGE_CAPABILITIES.includes(capability)) errors.push(`unknown capability: ${capability}`);
    }
  }
  const capabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  if (capabilities.includes("agent-identity")) {
    if (!isObject(manifest.cli)) {
      errors.push("cli must be an object when agent-identity is declared");
    } else {
      if (!nonEmptyString(manifest.cli.name)) errors.push("cli.name must be a non-empty string");
      if (!nonEmptyString(manifest.cli.configSubfolder)) errors.push("cli.configSubfolder must be a non-empty string");
      stringList(errors, "cli.identityVariables", manifest.cli.identityVariables, ENV_NAME_PATTERN);
      // The variable that points the CLI at the bot's config folder, and the token variables that
      // outrank it: the ones the identity package sets for agents (the folder) and clears (tokens).
      const identity = new Set(manifest.cli.identityVariables || []);
      if (!identity.has(manifest.cli.configDirVariable)) errors.push("cli.configDirVariable must be one of cli.identityVariables");
      stringList(errors, "cli.tokenVariables", manifest.cli.tokenVariables, ENV_NAME_PATTERN);
      for (const name of manifest.cli.tokenVariables || []) {
        if (!identity.has(name)) errors.push(`cli.tokenVariables entry ${name} must be one of cli.identityVariables`);
      }
      // Optional: the variable that turns the CLI's usage reports off. It says nothing about which
      // account the CLI acts as, so the push guard's identity checks must not cover it.
      const telemetry = manifest.cli.telemetryVariable;
      if (telemetry !== undefined && (!nonEmptyString(telemetry) || !ENV_NAME_PATTERN.test(telemetry) || identity.has(telemetry))) {
        errors.push("cli.telemetryVariable must be an environment variable name outside cli.identityVariables");
      }
    }
    const agent = manifest.agent;
    if (!isObject(agent)) {
      errors.push("agent must be an object when agent-identity is declared");
    } else {
      for (const key of ["packageId", "stateFolder", "commandNamespace"]) {
        if (!nonEmptyString(agent[key]) || !ID_PATTERN.test(agent[key])) errors.push(`agent.${key} must be a lowercase identifier`);
      }
      stringList(errors, "agent.networkDomains", agent.networkDomains, HOST_PATTERN);
    }
  }
  return errors;
}

export function validateForgeAdapters(capabilities, adapters) {
  const errors = [];
  for (const capability of capabilities) {
    const requirement = FORGE_CAPABILITY_REQUIRED_METHODS[capability];
    if (!requirement) continue;
    const group = adapters?.[requirement.group];
    if (!isObject(group)) {
      errors.push(`capability "${capability}" requires adapters.${requirement.group} to be an object`);
      continue;
    }
    for (const method of requirement.methods) {
      if (typeof group[method] !== "function") errors.push(`capability "${capability}" requires adapters.${requirement.group}.${method} to be a function`);
    }
    // The finding ids only setup can clear; the account readers look each warning up in it.
    if (capability === "agent-identity" && !(group.setupOnlyWarnings instanceof Set)) {
      errors.push(`capability "${capability}" requires adapters.${requirement.group}.setupOnlyWarnings to be a Set`);
    }
  }
  return errors;
}

// The one constructor every provider goes through, so an incomplete provider never loads.
export function defineForgeProvider({ manifest, adapters, client = null }) {
  const errors = [...validateForgeManifest(manifest), ...validateForgeAdapters(manifest?.capabilities || [], adapters)];
  if (errors.length > 0) throw new Error(`invalid forge provider ${manifest?.id ?? "(no id)"}:\n  ${errors.join("\n  ")}`);
  return Object.freeze({ id: manifest.id, manifest, adapters, client });
}

export const hasForgeCapability = (provider, capability) => Boolean(provider?.manifest.capabilities.includes(capability));
