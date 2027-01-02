#!/usr/bin/env node
// Home's pull request and CI status: the GitHub read (one query for many branches, through a fake
// `gh`), and the cache that keeps Home from waiting on it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { githubPullRequests } from "../../modules/forge/providers/github/pull-requests.mjs";
import { createPullRequestStatuses, withPullRequests } from "../cli/repository-pull-requests.mjs";
import { fakeManifest, makeFakeProvider } from "./fixtures/forge-fake-provider/index.mjs";

const REPO = "git:forge.example.test/example/project";
const settle = () => new Promise((resolve) => setImmediate(resolve));

await checkGitHubRead();
await checkCache();
await checkOverview();
console.log("repository-pull-requests-check passed");

async function checkGitHubRead() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-pull-requests-"));
  const savedPath = process.env.PATH;
  try {
    const log = path.join(root, "calls.log");
    const node = (number, state, rollup, extra = {}) => ({
      number, title: `Change ${number}`, url: `https://github.com/example/project/pull/${number}`, state, isDraft: false, isCrossRepository: false,
      statusCheckRollup: rollup ? { state: rollup } : null, ...extra,
    });
    const byBranch = {
      "feature/open": [node(1, "OPEN", "PENDING")],
      "feature/draft": [node(2, "OPEN", "FAILURE", { isDraft: true })],
      "feature/merged": [node(3, "MERGED", "SUCCESS")],
      "feature/closed": [node(4, "CLOSED", null, { updatedAt: "2026-01-03T00:00:00Z", closedAt: "2026-01-02T00:00:00Z" })],
      "feature/reopened": [node(6, "CLOSED", "ERROR"), node(5, "OPEN", "EXPECTED")],
      "feature/crowded": [...Array.from({ length: 10 }, (_, index) => node(30 - index, "CLOSED", null)), node(8, "OPEN", null)],
      "feature/fork": [node(7, "OPEN", "SUCCESS", { isCrossRepository: true })],
    };
    fs.writeFileSync(path.join(root, "gh"), `#!${process.execPath}
const args = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const byBranch = ${JSON.stringify(byBranch)};
const repository = {};
for (const arg of args) {
  const match = /^b(\\d+)=(.*)$/.exec(arg);
  if (!match) continue;
  const nodes = byBranch[match[2]] || [];
  repository["b" + match[1]] = { nodes: nodes.slice(0, 10) };
  if (args.some((text) => text.includes("open" + match[1] + ": pullRequests(") && text.includes("states: OPEN"))) {
    repository["open" + match[1]] = { nodes: nodes.filter((item) => item.state === "OPEN").slice(0, 10) };
  }
}
process.stdout.write(JSON.stringify({ data: { repository } }));
`, { mode: 0o755 });
    process.env.PATH = `${root}${path.delimiter}${savedPath}`;

    const branches = [...Object.keys(byBranch), "feature/none"];
    const statuses = await githubPullRequests.branchStatuses(root, "github.com/example/project", branches);
    assert.deepEqual([...statuses].map(([branch, { number, state, checks }]) => [branch, number, state, checks]), [
      ["feature/open", 1, "open", "pending"],
      ["feature/draft", 2, "draft", "failure"],
      ["feature/merged", 3, "merged", "success"],
      ["feature/closed", 4, "closed", null],
      ["feature/reopened", 5, "open", "pending"],
      ["feature/crowded", 8, "open", null],
    ], "an open pull request wins over a newer closed one; a fork's and a missing one are left out");
    assert.deepEqual([statuses.get("feature/closed").updatedAt, statuses.get("feature/closed").closedAt], ["2026-01-03T00:00:00Z", "2026-01-02T00:00:00Z"]);
    assert.equal(statuses.get("feature/open").checksUrl, "https://github.com/example/project/pull/1/checks");

    const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(calls().length, 1, "one query covers every branch");
    assert.deepEqual(calls()[0].slice(0, 4), ["api", "graphql", "--hostname", "github.com"]);
    const query = calls()[0].find((arg) => arg.startsWith("query="));
    assert.ok(!query.includes("feature/"), "branch names travel as variables");
    assert.match(query, /\bupdatedAt closedAt\b/, "the times are asked for, not only passed on");
    await githubPullRequests.branchStatuses(root, "github.com/example/project", Array.from({ length: 51 }, (_, index) => `b/${index}`));
    assert.equal(calls().length, 3, "more than fifty branches are split");
  } finally {
    process.env.PATH = savedPath;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function fakePullRequests(branchStatuses) {
  const unused = () => { throw new Error("unexpected call"); };
  const pullRequests = Object.fromEntries(Object.keys(githubPullRequests).map((method) => [method, unused]));
  return makeFakeProvider({
    manifest: { ...fakeManifest, capabilities: [...fakeManifest.capabilities, "pull-requests"] },
    adapters: { pullRequests: { ...pullRequests, branchStatuses } },
  });
}

async function checkCache() {
  let time = 1_000_000;
  let answer = async () => new Map([["a", { number: 1 }]]);
  const reads = [];
  const provider = fakePullRequests((_cwd, repo, branches, options) => {
    reads.push({ repo, branches, options });
    return answer();
  });
  const { statusesFor } = createPullRequestStatuses({ now: () => time, providers: [provider] });

  const first = statusesFor(REPO, ["a"]);
  assert.deepEqual([first.statuses.size, first.refreshing], [0, true], "the first request answers at once and starts a read");
  statusesFor(REPO, ["a"]);
  assert.equal(reads.length, 1, "a request during a read starts no second one");
  assert.equal(reads[0].repo, "forge.example.test/example/project");
  assert.deepEqual(reads[0].options.env, { FAKE_FORGE_CONFIG_DIR: null }, "the read runs as the person, not the agent account");
  await settle();
  const second = statusesFor(REPO, ["a"]);
  assert.deepEqual([second.statuses.get("a").number, second.refreshing, reads.length], [1, false, 1]);

  statusesFor(REPO, ["a", "b"]);
  assert.equal(reads.length, 2, "a branch not asked about yet is read at once");
  await settle();

  answer = async () => { throw new Error("offline"); };
  time += 60_000;
  assert.equal(statusesFor(REPO, ["a", "b"]).refreshing, true, "an answer a minute old is read again");
  await settle();
  const failed = statusesFor(REPO, ["a", "b"]);
  assert.deepEqual([failed.statuses.get("a").number, failed.refreshing, reads.length], [1, false, 3], "a failed read keeps the last answer and waits before retrying");

  const unsupported = createPullRequestStatuses({ providers: [makeFakeProvider()] }).statusesFor(REPO, ["a"]);
  assert.deepEqual([unsupported.statuses.size, unsupported.refreshing], [0, false], "a host without pull requests is never read");
  assert.equal(createPullRequestStatuses().statusesFor("local:abc", ["a"]).refreshing, false);
}

async function checkOverview() {
  const checkout = (branch, extra = {}) => ({ isWorktree: true, git: { branch, detached: false }, ...extra });
  const checkouts = [checkout("main", { isWorktree: false }), checkout("a"), checkout("b"), { isWorktree: true, git: { branch: null, detached: true } }, { isWorktree: true, git: null }];
  const repository = (data, extra = {}) => ({ repositoryId: REPO, domains: { runtime: { status: "available", data } }, ...extra });
  const asked = [];
  const statuses = { statusesFor: (id, branches) => { asked.push(branches); return { statuses: new Map([["a", { number: 1 }], ["main", { number: 9 }]]), refreshing: true }; } };
  const result = withPullRequests({ repositories: [repository({ checkouts }), repository(null), repository({ checkouts }, { fixture: true })] }, statuses);
  assert.deepEqual(asked, [["a", "b"]], "only linked worktrees on a branch are asked about, and never a mock repo");
  assert.deepEqual(result.repositories[0].domains.runtime.data.checkouts.map((item) => item.pullRequest?.number ?? null), [null, 1, null, null, null]);
  assert.equal(result.pullRequestsRefreshing, true);
}
