// A feature branch with an open pull request on a synthetic Git host, for checks of the delivery
// commands that read CI and review comments. The checkout is a real repository; the host is a test
// provider for forge.example.test whose answers follow a timeline, and the clock is injected, so a
// wait of two hours runs in milliseconds and no real host is named.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ForgeError } from "../../../modules/forge/index.mjs";
import { fakeAgentIdentity, fakeManifest, makeFakeProvider } from "../fixtures/forge-fake-provider/index.mjs";

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

export function git(cwd, ...args) {
  const result = spawnSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// One check in the forge contract's shape. `outcome` follows from the conclusion unless given.
export function check(name, conclusion = "success", extra = {}) {
  const outcomes = { success: "succeeded", skipped: "skipped", neutral: "skipped" };
  return {
    name, workflow: "CI", event: "pull_request", conclusion, outcome: conclusion === null ? "running" : outcomes[conclusion] ?? "failed",
    url: `https://forge.example.test/runs/${name}`, runId: "71", jobId: "701", startedAt: "2026-01-01T00:00:00Z", ...extra,
  };
}
export const running = (name, extra) => check(name, null, extra);

// With `linked`, the feature branch is checked out in a linked worktree and `main` stays in the
// primary checkout, `scene.primary`, as it does for real feature work.
export function makeScene(root, { branch = "feature/ci", linked = false } = {}) {
  const checkout = path.join(root, "checkout");
  const primary = linked ? path.join(root, "primary") : checkout;
  const stateRoot = path.join(root, "state");
  fs.mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main", primary);
  git(primary, "commit", "-q", "--allow-empty", "-m", "Base");
  const base = git(primary, "rev-parse", "HEAD");
  git(primary, "remote", "add", "origin", "https://forge.example.test/example/project.git");
  git(primary, "update-ref", "refs/remotes/origin/main", base);
  if (linked) git(primary, "worktree", "add", "-q", "-b", branch, checkout);
  else git(checkout, "switch", "-q", "-c", branch);
  git(checkout, "config", `branch.${branch}.remote`, "origin");
  git(checkout, "config", `branch.${branch}.merge`, `refs/heads/${branch}`);

  const scene = {
    checkout, primary, stateRoot, base, branch, start: Date.parse("2026-01-01T00:00:00Z"), now: 0, calls: [],
    // Adds a commit and, as a push does, moves the remote-tracking branch to it.
    push() {
      git(checkout, "commit", "-q", "--allow-empty", "-m", "Change");
      scene.head = git(checkout, "rev-parse", "HEAD");
      git(checkout, "update-ref", `refs/remotes/origin/${branch}`, scene.head);
      return scene.head;
    },
    // What the host answers: the newest entry whose `at` (seconds since the run began) has passed.
    // `account` is the agent's own account on the host; null means agents act as the user.
    account: { login: "agent-bot", user: "project-owner" },
    // `pullRequestsByBranch`, once set, answers for each branch by name, and with none for any other;
    // the host does not answer for `failBranch`.
    timeline: [], baseChecks: [], pullRequests: null, pullRequestsByBranch: null, attempts: {}, stopped: { timedOut: [], noMachine: [] }, logs: {}, threads: null,
    // Review threads the host knows by id ({ number, repo, resolved }), the writes made to them, and
    // the pull requests opened.
    hostThreads: {}, threadWrites: [], opened: [],
    // The open pull request's body and the bodies written to it, the conversation's comments, the
    // runs restarted, the pull requests already merged, and the writes the host refuses, by method name.
    body: "", bodies: [], comments: [], reruns: [], merged: [], refuses: {},
  };
  scene.push();
  const called = (name, value) => { scene.calls.push(name); return value; };
  const frame = () => scene.timeline.filter((entry) => (entry.at ?? 0) * 1000 <= scene.now - scene.began).at(-1) ?? {};
  scene.pullRequest = (patch = {}) => ({
    number: 160, headRefName: branch, headRefOid: scene.head, baseRefName: "main", isCrossRepository: false, state: "OPEN",
    url: "https://forge.example.test/example/project/pull/160", author: "agent-bot", body: scene.body, ...patch,
  });
  // A write the host answers with a refusal of its own, as for a missing permission.
  const refuse = (name) => { if (scene.refuses[name]) throw new ForgeError("http", scene.refuses[name], { status: 403 }); };
  const unused = () => { throw new Error("the delivery scene does not implement this host call"); };
  const pullRequests = {
    repositoryUrl: (repo) => `https://${repo}`,
    pullRequestUrl: (repo, number) => `https://${repo}/pull/${number}`,
    checkRunUrl: (repo, id) => `https://${repo}/runs/${id}`,
    repositoryInfo: async () => called("repositoryInfo", { url: "https://forge.example.test/example/project", fullName: "example/project", defaultBranch: "main" }),
    async findPullRequests(_cwd, _repo, askedBranch, options = {}) {
      called("findPullRequests");
      // `failReadBack`: the host stops answering once a pull request was opened.
      if (scene.failReadBack && scene.opened.length > 0) throw new Error("host unreachable");
      // How long this read takes, for a command whose limits start before it.
      scene.now += scene.slowRead ?? 0;
      scene.lastOptions = options;
      if (scene.hang) await new Promise((resolve) => { setTimeout(resolve, scene.hang); });
      if (scene.hostError) throw new ForgeError("unavailable", scene.hostError);
      if (scene.failBranch === askedBranch) throw new ForgeError("unavailable", "no answer for this branch");
      if (scene.pullRequestsByBranch) return scene.pullRequestsByBranch[askedBranch] ?? [];
      // The body is the one the host holds now, whenever the pull request was listed first.
      return (scene.pullRequests ?? [scene.pullRequest()]).map((pr) => ({ ...pr, body: scene.body }));
    },
    async pullRequestChecks() {
      called("pullRequestChecks");
      const { error, state = "OPEN", head = scene.head, base: baseBranch = "main", mergeable = "mergeable", checks = [] } = frame();
      if (error) throw new ForgeError("unavailable", error);
      // What else happens while the host answers this one read.
      const { meanwhile } = scene;
      scene.meanwhile = null;
      await meanwhile?.();
      return { state, head, base: baseBranch, mergeable, checks };
    },
    async commitChecks(_cwd, _repo, sha) {
      called("commitChecks");
      scene.duringBaseRead?.();
      return sha === base ? scene.baseChecks : [];
    },
    // An attempt of "unknown" is a run the host does not describe.
    checkRun: async (_cwd, repo, id) => scene.attempts[id] === "unknown" ? Promise.reject(new ForgeError("unavailable", "no answer")) : called("checkRun", {
      id, attempt: scene.attempts[id] ?? 1, status: "completed", conclusion: scene.runConclusion ?? "failure", headBranch: branch, headSha: git(checkout, "rev-parse", "HEAD"),
      url: `https://${repo}/runs/${id}`,
    }),
    // A restart is the run's next attempt; `onRerun` is what the host shows from then on.
    async rerunFailedChecks(_cwd, _repo, id) {
      refuse("rerunFailedChecks");
      scene.reruns.push(String(id));
      scene.attempts[id] = (scene.attempts[id] ?? 1) + 1;
      scene.onRerun?.(id);
      return called("rerunFailedChecks");
    },
    async editBody(_cwd, _repo, _number, body) {
      scene.bodies.push(body);
      scene.body = body;
      return called("editBody");
    },
    // A conversation old enough that no reviewer's first comment is waited for.
    readConversation: async () => called("readConversation", {
      createdAt: "2026-01-01T00:00:00Z", commits: [{ oid: git(checkout, "rev-parse", "HEAD"), committedAt: "2026-01-01T00:00:00Z" }], comments: scene.comments, reviews: [],
    }),
    async comment(_cwd, _repo, _number, body) {
      scene.comments = [...scene.comments, { author: "agent-bot", body, createdAt: "2026-01-01T00:01:00Z", viewerDidAuthor: true }];
      return called("comment");
    },
    // `merged: null` is a host that cannot say.
    findMergedPullRequests: async () => (scene.merged ? called("findMergedPullRequests", scene.merged) : Promise.reject(new ForgeError("unavailable", "no answer"))),
    async stoppedJobs() {
      called("stoppedJobs");
      if (!scene.stopped) throw new ForgeError("unavailable", "no answer");
      return scene.stopped;
    },
    async jobLog(_cwd, _repo, jobId) {
      called("jobLog");
      if (scene.logs[jobId] === undefined) throw new ForgeError("unavailable", "the log is gone");
      return scene.logs[jobId];
    },
    async reviewThreads(_cwd, _repo, _number, options = {}) {
      scene.lastOptions = options;
      return called("reviewThreads", { author: "agent-bot", threads: [], reviews: [], comments: [], ...scene.threads });
    },
    async reviewThread(_cwd, _repo, threadId, options = {}) {
      scene.lastOptions = options;
      const found = scene.hostThreads[threadId];
      return called("reviewThread", found ? { id: threadId, number: 160, repo: "example/project", resolved: false, ...found } : null);
    },
    async replyToThread(_cwd, _repo, threadId, body, options = {}) {
      scene.threadWrites.push({ action: "reply", threadId, body, env: options.env });
      return called("replyToThread", { url: `https://forge.example.test/example/project/pull/160#reply-${scene.threadWrites.length}` });
    },
    async resolveThread(_cwd, _repo, threadId, options = {}) {
      scene.threadWrites.push({ action: "resolve", threadId, env: options.env });
      return called("resolveThread", { resolved: true });
    },
    // Opens from the branch as the host holds it: the remote-tracking ref, or `scene.hostHead` for a
    // push that reached the host after the command checked.
    async createPullRequest(_cwd, repo, request) {
      refuse("createPullRequest");
      scene.opened.push({ repo, ...request });
      scene.body = request.body;
      const url = "https://forge.example.test/example/project/pull/161";
      const headRefOid = scene.hostHead ?? git(checkout, "rev-parse", `refs/remotes/origin/${request.head}`);
      scene.pullRequests = [...(scene.pullRequests ?? []), scene.pullRequest({ number: 161, url, headRefOid })];
      return called("createPullRequest", { number: 161, url });
    },
    ...Object.fromEntries(["markReady", "commitCheckRuns", "runJobs", "deleteBranch", "branchStatuses", "headReference"].map((name) => [name, unused])),
  };
  const agentIdentity = {
    ...fakeAgentIdentity,
    readStoredLogin: () => ({ loggedIn: Boolean(scene.account), hasToken: Boolean(scene.account), user: scene.account?.login ?? null }),
    readAccount: async () => called("readAccount", { login: scene.account.login, scopes: [], expiresAt: null }),
    readLogin: async () => called("readLogin", scene.account?.user ?? "project-owner"),
  };
  const provider = makeFakeProvider({
    manifest: { ...fakeManifest, capabilities: [...fakeManifest.capabilities, "pull-requests"] }, adapters: { pullRequests, agentIdentity },
  });
  scene.providers = [provider];
  scene.clock = { now: () => scene.start + scene.now, sleep: async (ms) => { scene.now += ms; await scene.onSleep?.(); } };
  // Every timeline counts from the moment the command under test starts.
  scene.begin = () => { scene.began = scene.now; scene.calls = []; };
  scene.begin();
  return scene;
}
