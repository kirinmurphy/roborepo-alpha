// The one place RoboRepo runs `gh`. Delivery uses the raw runner; branch protection uses the
// REST calls built on it. Every call names its repository explicitly, so none depends on which
// checkout the process happens to be in.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GIT_NETWORK_TIMEOUT_MS } from "../../../repositories/git-remote-operations.mjs";
import { ForgeError } from "../../errors.mjs";

const execFileAsync = promisify(execFile);

// A null value in `env` removes that variable, so a call can run as the person's own account even
// when the surrounding shell points GH_CONFIG_DIR at the bot.
//
// gh sends usage reports to cafe.github.com from a small sample of calls. Codex's sandbox allows only
// the GitHub hosts RoboRepo needs, and ends the whole command when a process in it asks for another,
// so one report stopped a CI wait that polls for minutes.
function mergedEnv(extra) {
  const merged = { ...process.env, ...extra, GH_PROMPT_DISABLED: "1", GH_TELEMETRY: "false" };
  for (const [key, value] of Object.entries(extra || {})) if (value === null) delete merged[key];
  return merged;
}

export async function runGh(cwd, args, input = "", { timeoutMs = GIT_NETWORK_TIMEOUT_MS, env = null, maxBuffer = 1024 * 1024 } = {}) {
  const pending = execFileAsync("gh", args, {
    cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer,
    env: mergedEnv(env),
  });
  pending.child.stdin.on("error", () => {});
  pending.child.stdin.end(input);
  const result = await pending;
  return result.stdout;
}

// Why a GitHub read or write failed; ForgeError describes the two kinds callers branch on.
export class GitHubError extends ForgeError {
  constructor(kind, message, options) {
    super(kind, message, options);
    this.name = "GitHubError";
  }
}

// Nothing here can tell whether the command ran in a sandbox, so the advice names both causes.
export const TLS_FAILURE = "gh could not verify GitHub's certificate. That is not a token problem. If the command ran in a sandbox that blocks the system's certificate check, run it outside the sandbox; otherwise check this machine's certificate trust settings";

// `gh api` exits non-zero on an HTTP error, with GitHub's JSON error body on stdout and
// "gh: <message> (HTTP <status>)" on stderr.
export function describeGhFailure(error) {
  if (error?.code === "ENOENT") return new GitHubError("unavailable", "the GitHub CLI (gh) is not installed");
  const stderr = String(error?.stderr || "");
  const http = stderr.match(/\(HTTP (\d{3})\)/);
  if (http) {
    let message = stderr.replace(/^gh:\s*/, "").replace(/\s*\(HTTP \d{3}\)[\s\S]*$/, "").trim();
    try {
      message = JSON.parse(error.stdout).message || message;
    } catch {}
    return new GitHubError("http", message, { status: Number(http[1]) });
  }
  // Checked before the sign-in patterns: a certificate that could not be verified says nothing
  // about the token, and `gh auth status` reports the token invalid after one. A sandbox that
  // blocks the system's certificate check (macOS trustd) is the usual cause.
  if (/x509:|tls: failed to verify|certificate signed by unknown authority|OSStatus -26276/i.test(stderr)) {
    return new GitHubError("unavailable", TLS_FAILURE);
  }
  if (/gh auth login|not logged in|authentication/i.test(stderr)) {
    return new GitHubError("unavailable", "the GitHub CLI is not signed in (run: gh auth login)");
  }
  if (error?.killed || error?.signal) return new GitHubError("unavailable", "GitHub did not answer in time");
  // A GraphQL error (`gh: Could not resolve to a node …`) has no HTTP status and lands here; the raw
  // text stays on the error for a caller that knows one such answer.
  return Object.assign(new GitHubError("unavailable", "GitHub could not be reached"), { ghStderr: stderr });
}

export const unreadable = () => new GitHubError("unavailable", "GitHub returned a response that could not be read");

// One GraphQL read's `data`. A null variable is left out, which GraphQL reads as null. `options` are
// runGh's.
export async function graphql(cwd, host, query, variables, options) {
  const args = ["api", "graphql", "--hostname", host, "-f", `query=${query}`];
  for (const [key, value] of Object.entries(variables)) {
    if (value !== null) args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
  }
  return (await readJson(cwd, args, options)).data;
}

// One REST read on `host`, under runGh's options.
export const restJson = (cwd, host, endpoint, options) => readJson(cwd, ["api", "--hostname", host, endpoint], options);

// Any gh call that prints JSON, with a failure described as a GitHubError.
export async function readJson(cwd, args, options) {
  try {
    return JSON.parse(await runGh(cwd, args, "", options));
  } catch (error) {
    throw error instanceof SyntaxError ? unreadable() : describeGhFailure(error);
  }
}

// `--hostname` keeps every call on github.com even when GH_HOST names an Enterprise host, where a
// repo of the same name could otherwise receive the protection changes.
async function api(context, endpoint, { method = "GET", body = null } = {}) {
  const args = ["api", "--hostname", "github.com", "--method", method, "-H", "Accept: application/vnd.github+json", endpoint];
  if (body) args.push("--input", "-");
  let stdout;
  try {
    stdout = await runGh(context.cwd, args, body ? JSON.stringify(body) : "", { timeoutMs: context.timeoutMs, env: context.env });
  } catch (error) {
    throw describeGhFailure(error);
  }
  // Some writes answer 204 with no body.
  if (stdout.trim() === "") return null;
  try {
    return JSON.parse(stdout);
  } catch {
    throw new GitHubError("unavailable", "GitHub returned a response that could not be read");
  }
}

// `gh api -i user`: the signed-in account plus what the response headers say about the token (its
// scopes and expiry). Fine-grained tokens send no scopes header, so `scopes` is then null.
async function tokenInfo(context) {
  let stdout;
  try {
    stdout = await runGh(context.cwd, ["api", "-i", "--hostname", "github.com", "--method", "GET", "user"], "", { timeoutMs: context.timeoutMs, env: context.env });
  } catch (error) {
    throw describeGhFailure(error);
  }
  const split = stdout.search(/\r?\n\r?\n/);
  const head = split < 0 ? stdout : stdout.slice(0, split);
  const headers = new Map();
  for (const line of head.split(/\r?\n/).slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  let login = null;
  try {
    login = JSON.parse(split < 0 ? "" : stdout.slice(split).trim()).login ?? null;
  } catch {
    throw new GitHubError("unavailable", "GitHub returned a response that could not be read");
  }
  const scopeHeader = headers.get("x-oauth-scopes");
  const expiry = headers.get("github-authentication-token-expiration");
  const expiresAt = expiry ? new Date(expiry.replace(" UTC", "Z").replace(" ", "T")) : null;
  return {
    login,
    scopes: scopeHeader === undefined ? null : scopeHeader.split(",").map((scope) => scope.trim()).filter(Boolean),
    expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
  };
}

const repoPath = (repo) => `repos/${repo}`;

const PAGE_SIZE = 100;
// A list longer than this many pages is far beyond any real repo; stopping keeps a misbehaving
// answer from looping forever.
const MAX_PAGES = 20;

// Every item of a paged list. `pick` takes the items out of one page's body. A page shorter than
// PAGE_SIZE is the last one, so a list of 100 or fewer items costs one request, as before.
async function allPages(context, endpoint, pick = (body) => body) {
  const items = [];
  const separator = endpoint.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = pick(await api(context, `${endpoint}${separator}per_page=${PAGE_SIZE}&page=${page}`)) || [];
    items.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return items;
}

// Where GitHub lists code scanning's default setup, the one dynamic workflow that runs on pull requests.
const CODE_SCANNING_PATH = "dynamic/github-code-scanning/";

// The answer of a read, or null when GitHub answered 404.
async function unlessNotFound(pending) {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof GitHubError && error.kind === "http" && error.status === 404) return null;
    throw error;
  }
}

// `context` is `{ cwd, timeoutMs }`; `repo` is `owner/name`.
export const githubClient = {
  host: "github.com",
  supported: true,
  run: runGh,

  repository: (context, repo) => api(context, repoPath(repo)),

  tokenInfo,

  // GitHub's own spelling of an account's login, or null when there is no such account.
  async accountLogin(context, login) {
    try {
      return (await api(context, `users/${encodeURIComponent(login)}`)).login;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return null;
      throw error;
    }
  },

  // An account's numeric id, which its noreply email address starts with.
  accountId: async (context, login) => (await api(context, `users/${encodeURIComponent(login)}`)).id,

  // An account's effective access to a repo: "admin", "write", "read", or "none" (GitHub's
  // `permission` field, where Maintain reads as write and Triage as read). A Read collaborator is a
  // collaborator that still cannot push.
  async collaboratorPermission(context, repo, login) {
    try {
      return (await api(context, `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`)).permission || "none";
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return "none";
      throw error;
    }
  },

  // Invitations still waiting on a repo (as its admin), and those waiting for the signed-in account.
  repoInvitations: (context, repo) => allPages(context, `${repoPath(repo)}/invitations`),
  userInvitations: (context) => allPages(context, "user/repository_invitations"),
  // Invites a new collaborator with Write access, or raises an existing one to Write.
  inviteCollaborator: (context, repo, login) => api(context, `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}`, { method: "PUT", body: { permission: "push" } }),
  acceptInvitation: (context, id) => api(context, `user/repository_invitations/${id}`, { method: "PATCH" }),

  async login(context) {
    return (await api(context, "user")).login;
  },

  // Every active rule that applies to the branch, from any ruleset at any level.
  branchRules: (context, repo, branch) => allPages(context, `${repoPath(repo)}/rules/branches/${encodeURIComponent(branch)}`),

  // A branch's classic (pre-ruleset) branch protection settings. GitHub answers 404 when the
  // branch has none, and also to an account that cannot administer the repo.
  branchProtection: (context, repo, branch) => api(context, `${repoPath(repo)}/branches/${encodeURIComponent(branch)}/protection`),

  // The list carries no rules; `ruleset` reads one in full.
  rulesets: (context, repo) => allPages(context, `${repoPath(repo)}/rulesets`),
  ruleset: (context, repo, id) => api(context, `${repoPath(repo)}/rulesets/${id}`),

  createRuleset: (context, repo, body) => api(context, `${repoPath(repo)}/rulesets`, { method: "POST", body }),
  updateRuleset: (context, repo, id, body) => api(context, `${repoPath(repo)}/rulesets/${id}`, { method: "PUT", body }),

  // The workflow files GitHub runs from `ref`: the `.yml` and `.yaml` files directly in
  // `.github/workflows/`, each as its repo `path` and the `sha` of its content. GitHub ignores
  // files in subfolders, so they are left out. A 404 means the branch has no workflow folder, read
  // as `[]`. This is the contents endpoint, not an Actions one, so it still answers when Actions is
  // turned off.
  async workflowFiles(context, repo, ref) {
    const entries = await unlessNotFound(api(context, `${repoPath(repo)}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`));
    // A 404 is null here. A file at that path, rather than a folder, answers with one object.
    if (!Array.isArray(entries)) return [];
    return entries.filter((entry) => entry.type === "file" && /\.ya?ml$/i.test(entry.name))
      .map(({ path, sha }) => ({ path, sha })).sort((a, b) => (a.path < b.path ? -1 : 1));
  },

  // The text of a file `workflowFiles` listed, by its `sha`, or null when GitHub answered 404 or sent
  // no content. Reading by content hash rather than branch name keeps every file at the commit that
  // was listed, even when the branch moves between reads.
  async workflowText(context, repo, sha) {
    const blob = await unlessNotFound(api(context, `${repoPath(repo)}/git/blobs/${sha}`));
    return blob?.content ? Buffer.from(blob.content, "base64").toString("utf8") : null;
  },

  // The checks that report on pull requests, from the workflows that count: each active workflow
  // whose file is among `workflowFiles` (the caller passes the default branch's files that name the
  // `pull_request` event, or whose text could not be read), plus code scanning's default setup when
  // active, which GitHub runs from a repo setting rather than a file and lists under
  // `dynamic/github-code-scanning/`. GitHub's other dynamic workflows (Pages, Dependabot updates,
  // Copilot) are not CI a merge ruleset should wait for, and counting them would keep a removed
  // CI's checks in any repo that has one turned on. GitHub keeps an `active` record for a workflow
  // file that has left the default branch, so `state` alone cannot exclude a removed workflow.
  // `workflows` is the paths that count: every file in `workflowFiles`, active or not, plus the
  // active code scanning workflow. `jobs` is the successful job names from the newest successful
  // pull-request run of each active one, combined, or null when none has such a run with a passing
  // job, so the caller can keep the checks it already requires. Asking GitHub for `status=success`
  // passes over cancelled and failed runs. Each workflow is asked for its own newest run, so a
  // quiet workflow is never crowded out by a busy one.
  //
  // A 404 from the workflow list means Actions is turned off: `actionsOff` is true and only the
  // workflow files count, since code scanning's default setup does not run then. A 404 for one
  // workflow's runs or one run's jobs (deleted between reads) leaves the names incomplete: `jobs` is then null, so the
  // caller keeps the checks it already requires rather than drop that workflow's checks on a partial
  // list. It never changes which workflows count. Any other error is thrown.
  async pullRequestCheckJobs(context, repo, workflowFiles) {
    const onDefaultBranch = new Set(workflowFiles);
    const listed = await unlessNotFound(allPages(context, `${repoPath(repo)}/actions/workflows`, (body) => body.workflows));
    if (listed === null) return { workflows: workflowFiles, jobs: null, actionsOff: true };
    const active = listed.filter((workflow) => workflow.state === "active");
    const codeScanning = active.filter((workflow) => String(workflow.path).startsWith(CODE_SCANNING_PATH));
    const counted = active.filter((workflow) => onDefaultBranch.has(workflow.path)).concat(codeScanning);
    const names = new Set();
    let incomplete = false;
    // One request at a time, so a failed read leaves no other `gh` request running.
    for (const workflow of counted) {
      const runs = await unlessNotFound(api(context, `${repoPath(repo)}/actions/workflows/${workflow.id}/runs?event=pull_request&status=success&per_page=1`));
      if (runs === null) { incomplete = true; continue; }
      const run = runs.workflow_runs?.[0];
      if (!run) continue;
      const jobs = await unlessNotFound(allPages(context, `${repoPath(repo)}/actions/runs/${run.id}/jobs`, (body) => body.jobs));
      if (jobs === null) { incomplete = true; continue; }
      for (const job of jobs) if (job.conclusion === "success") names.add(job.name);
    }
    return {
      workflows: [...workflowFiles, ...codeScanning.map((workflow) => workflow.path)],
      jobs: names.size > 0 && !incomplete ? [...names].sort() : null,
      actionsOff: false,
    };
  },
};
