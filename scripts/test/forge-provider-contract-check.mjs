#!/usr/bin/env node
// The forge provider contract and registry, end to end with a fake provider for forge.example.test:
// the shipped GitHub provider and the fake both load, a provider missing a capability's method is
// refused at load naming the method, and the shared code (protect's read, the status command, doctor,
// the portal, and the permission render) reads the provider it is given. The fake never ships: it
// reaches the registry only through each lookup's `providers` option.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-forge-contract-"));
isolateGitConfig(root);
// The status and portal reads resolve the state root when they load, so it is set first.
process.env.ROBOREPO_STATE_ROOT = path.join(root, "state");
process.env.HOME = path.join(root, "home");
fs.mkdirSync(process.env.HOME, { recursive: true });

const { defineForgeProvider, validateForgeManifest } = await import("../../modules/forge/contract.mjs");
const { listForgeProviders, providerForRemoteUrl, providerForRepositoryId } = await import("../../modules/forge/registry.mjs");
const { githubProvider } = await import("../../modules/forge/providers/github/index.mjs");
const { fakeAgentIdentity, fakeManifest, fakeProvider, makeFakeProvider } = await import("./fixtures/forge-fake-provider/index.mjs");
const { readProtection } = await import("../../modules/forge/protection.mjs");
const { readRepoAgentAccess } = await import("../../modules/forge/agent-identity.mjs");
const { doctorLines, explainBotRepoAccess, formatReport, readCurrentAgentIdentity } = await import("../cli/forge-identity.mjs");
const { listPortalForgeProviders, loadAgentIdentityAccount } = await import("../cli/repository-agent-identity.mjs");
const { claudePermissions, renderCodexRules, resolveBehaviors } = await import("../harnesses/permissions-render.mjs");

const providers = [githubProvider, fakeProvider];
const FAKE_REPO = "git:forge.example.test/example/project";

try {
  // gh's usage reports go to a host Codex's sandbox refuses, which ends the RoboRepo command that ran gh.
  const ghDir = path.join(root, "gh-env-bin");
  fs.mkdirSync(ghDir);
  fs.writeFileSync(path.join(ghDir, "gh"), "#!/bin/sh\nprintf %s \"$GH_TELEMETRY\"\n", { mode: 0o755 });
  const { githubClient } = await import("../../modules/forge/providers/github/client.mjs");
  const ghPath = `${ghDir}${path.delimiter}${process.env.PATH}`;
  assert.equal(await githubClient.run(root, ["api", "user"], "", { env: { PATH: ghPath } }), "false", "every gh call turns gh's telemetry off");

  // Loading and validation.
  assert.deepEqual(listForgeProviders().map((provider) => provider.id), ["github"], "only GitHub ships");
  assert.equal(fakeProvider.id, "fake-forge");
  const { invite: _invite, ...withoutInvite } = fakeAgentIdentity;
  assert.throws(() => makeFakeProvider({ adapters: { agentIdentity: withoutInvite } }), /capability "agent-identity" requires adapters\.agentIdentity\.invite to be a function/);
  assert.throws(() => makeFakeProvider({ manifest: { ...fakeManifest, capabilities: [...fakeManifest.capabilities, "branch-protection"] } }), /requires adapters\.branchProtection to be an object/);
  const { setupOnlyWarnings: _setupOnly, ...withoutSetupOnly } = fakeAgentIdentity;
  assert.throws(() => makeFakeProvider({ adapters: { agentIdentity: withoutSetupOnly } }), /requires adapters\.agentIdentity\.setupOnlyWarnings to be a Set/);
  // Home reads every worktree branch's pull request. Review requests read a pull request's conversation and post to it, and a post-merge wrap-up
  // finds the merged pull request, reads its commit's CI and a failed run's jobs, and deletes its branch. The CI wait reads a
  // pull request's checks, the base commit's, a failed job's log, and which jobs the host itself stopped.
  // Review-thread replies and resolves read the thread first, and `pr-open` opens the pull request.
  const pullRequestManifest = { ...fakeManifest, capabilities: [...fakeManifest.capabilities, "pull-requests"] };
  for (const method of ["readConversation", "comment", "findMergedPullRequests", "commitCheckRuns", "deleteBranch", "branchStatuses",
    "pullRequestChecks", "commitChecks", "jobLog", "stoppedJobs", "runJobs", "reviewThreads", "reviewThread", "replyToThread", "resolveThread",
    "createPullRequest", "headReference"]) {
    const { [method]: _missing, ...pullRequests } = githubProvider.adapters.pullRequests;
    assert.throws(() => makeFakeProvider({ manifest: pullRequestManifest, adapters: { pullRequests } }),
      new RegExp(`requires adapters\\.pullRequests\\.${method} to be a function`));
  }
  assert.match(validateForgeManifest({ ...fakeManifest, cli: undefined }).join("\n"), /cli must be an object/);
  assert.match(validateForgeManifest({ ...fakeManifest, cli: { ...fakeManifest.cli, telemetryVariable: fakeManifest.cli.tokenVariables[0] } }).join("\n"), /telemetryVariable must be .* outside cli\.identityVariables/);
  assert.match(validateForgeManifest({ ...fakeManifest, capabilities: ["teleport"] }).join("\n"), /unknown capability: teleport/);
  assert.throws(() => defineForgeProvider({ manifest: { ...fakeManifest, hosts: [] }, adapters: {} }), /hosts must be a non-empty array/);
  console.log("✓ GitHub and the fake load; a missing method or a bad manifest is refused at load, named.");

  // What GitHub says about a cancelled job, in its own words: only the annotation tells a job it had no
  // machine for from one stopped while queued, since neither has a runner or steps.
  if (process.platform === "win32") {
    console.log("skip: the fake gh executable needs a POSIX host");
  } else {
    const queued = { conclusion: "cancelled", runner_id: 0, steps: [] };
    const ran = { conclusion: "cancelled", runner_id: 9, steps: [{ name: "Set up job" }] };
    const notAcquired = "The job was not acquired by Runner of type hosted even after multiple attempts";
    const cancelledJobs = [
      { ...queued, id: 1, says: [notAcquired, "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times."] },
      { ...queued, id: 2, says: ["The run was canceled by @someone."] },
      { ...queued, id: 3, says: ["Canceling since a higher priority waiting request for ci-CI-refs/pull/1/merge exists"] },
      { ...queued, id: 4, says: [] },
      { ...ran, id: 5, says: ["The run was canceled by @someone.", "The operation was canceled."] },
      { ...ran, id: 6, says: ["The job has exceeded the maximum execution time of 15m0s"] },
      { ...ran, id: 7, says: [notAcquired] },
      { ...ran, id: 8, conclusion: "timed_out", says: [] },
      { ...ran, id: 9, conclusion: "failure", says: ["Process completed with exit code 1."] },
    ];
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const jobs = ${JSON.stringify(cancelledJobs)};
const annotated = process.argv.at(-1).match(/check-runs.(\\d+).annotations/);
process.stdout.write(JSON.stringify(annotated
  ? jobs.find((job) => job.id === Number(annotated[1])).says.map((message) => ({ message }))
  : { jobs: jobs.map(({ says, ...job }) => job) }));
`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      assert.deepEqual(await githubProvider.adapters.pullRequests.stoppedJobs(root, "github.com/example/project", "71"), { timedOut: ["6", "8"], noMachine: ["1"] });
    } finally {
      process.env.PATH = savedPath;
    }
    console.log("✓ GitHub's cancelled jobs split into no machine, time limit, and stopped by a person or a newer push.");
  }

  // The registry finds a repo's provider by host, and a remote by the provider that parses it.
  assert.equal(providerForRepositoryId(FAKE_REPO, { providers }).provider, fakeProvider);
  assert.equal(providerForRepositoryId("git:github.com/example/project", { providers }).provider, githubProvider);
  assert.equal(providerForRepositoryId(FAKE_REPO).provider, null, "without the fake, its host has no provider");
  assert.equal(providerForRepositoryId("local:abc"), null);
  assert.equal(providerForRemoteUrl("https://forge.example.test/example/project.git", { providers })?.provider, fakeProvider);
  assert.deepEqual(providerForRemoteUrl("git@github.com:Example/Project.git"), { provider: githubProvider, host: "github.com", repo: "example/project" });
  console.log("✓ The registry resolves repos and remotes to their provider, and a host it lacks to none.");

  // protect's read: the fake has no branch protection, so the repo reads as unsupported, with the
  // manual steps of the providers that do.
  const protection = await readProtection({ repositoryId: FAKE_REPO, cwd: root }, { providers });
  assert.equal(protection.state, "unsupported");
  assert.equal(protection.reason, "forge.example.test is not GitHub");
  assert.equal(protection.repository, "example/project");
  assert.deepEqual(protection.manualSteps, githubProvider.adapters.branchProtection.manualSteps);
  console.log("✓ roborepo protect's read reports the missing capability for a repo on the fake's host.");

  // The bot's repo read on a host RoboRepo cannot protect: the adapter gets the repo's host, and the
  // protection finding points at the host's own settings, not at `roborepo protect`.
  const accessCalls = [];
  const spied = makeFakeProvider({ adapters: { agentIdentity: { ...fakeAgentIdentity, readRepoAccess: async (_bot, repo, _login, options) => { accessCalls.push({ repo, ...options }); return []; } } } });
  const access = await readRepoAgentAccess({ provider: spied, repositoryId: FAKE_REPO, cwd: root, stateDir: path.join(root, "state"), botLogin: "fake-bot" });
  assert.deepEqual(accessCalls, [{ repo: "example/project", userAdmin: null, host: "forge.example.test" }]);
  const unprotected = access.problems.find((entry) => entry.id === "protection");
  assert.equal(access.state, "problem");
  assert.match(unprotected.fix, /RoboRepo cannot manage branch rules on Fake Forge; set rules in the repo's settings there/);
  assert.doesNotMatch(unprotected.fix, /roborepo protect/);
  console.log("✓ The bot's repo read passes the host, and unsupported protection points at the host's settings.");

  // The status command's read and text, under the fake's name.
  const status = await readCurrentAgentIdentity({ provider: fakeProvider, repositoryId: FAKE_REPO, cwd: root });
  assert.equal(status.state, "not-set-up");
  assert.equal(status.repository, "example/project");
  assert.equal(formatReport(status, fakeProvider), "Fake Forge agent identity is not set up (optional). Run roborepo git fake-forge setup in your own terminal to let agents act on Fake Forge as a bot account.");
  console.log("✓ The shared status reports \"not set up\" under the fake provider's name.");

  // Doctor's line in a checkout on the fake's host, and none for GitHub there.
  const checkout = path.join(root, "checkout");
  for (const args of [["init", "-q", "-b", "main", checkout], ["-C", checkout, "remote", "add", "origin", "https://forge.example.test/example/project.git"]]) {
    const result = spawnSync("git", args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const lines = await doctorLines({ cwd: checkout, providers });
  assert.deepEqual(lines, [{ level: "ok", text: "Fake Forge agent identity not set up (optional) — run roborepo git fake-forge setup in your own terminal" }]);
  assert.deepEqual(await doctorLines({ cwd: checkout }), [], "the shipped providers add no line on another host");
  assert.equal(await explainBotRepoAccess({ cwd: checkout, env: {}, providers }), null, "a shell not routed through the fake's bot is not its problem");
  console.log("✓ Doctor checks the provider that serves the repo, and only that one.");

  // The portal lists the fake and names it in the account it reads.
  assert.deepEqual(listPortalForgeProviders({ providers }).map(({ id, displayName, hosts }) => ({ id, displayName, hosts })), [
    { id: "github", displayName: "GitHub", hosts: ["github.com"] },
    { id: "fake-forge", displayName: "Fake Forge", hosts: ["forge.example.test"] },
  ]);
  const account = await loadAgentIdentityAccount({ providerId: "fake-forge", providers, stateRoot: path.join(root, "state"), fresh: true });
  assert.deepEqual(account.provider, { id: "fake-forge", displayName: "Fake Forge" });
  assert.equal(account.state, "not-set-up");
  assert.equal(account.guide.command, "roborepo git fake-forge setup");
  await assert.rejects(loadAgentIdentityAccount({ providerId: "nope", providers }), (error) => error.code === "BAD_REQUEST");
  console.log("✓ The portal lists the fake provider and names it in the account response.");

  // Per-provider buckets: with only the fake's identity on, GitHub's behaviors keep their defaults.
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests", "inventory", "agent-permissions.json"), "utf8"));
  const tagged = manifest.behaviors.filter((behavior) => behavior.host === "github" && behavior.agentIdentityBucket);
  assert.ok(tagged.length > 0, "the inventory has GitHub behaviors with an identity bucket");
  const bucketsUnder = (ids) => new Map(resolveBehaviors(manifest, {}, { agentIdentityProviders: ids }).map((behavior) => [behavior.id, behavior.bucket]));
  const off = bucketsUnder([]);
  const fakeOnly = bucketsUnder(["fake-forge"]);
  const githubOn = bucketsUnder(["github"]);
  for (const behavior of tagged) {
    assert.equal(fakeOnly.get(behavior.id), behavior.bucket, `${behavior.id}: the fake's identity leaves GitHub's default`);
    assert.equal(githubOn.get(behavior.id), behavior.agentIdentityBucket, `${behavior.id}: GitHub's identity lifts it`);
  }
  assert.deepEqual(fakeOnly, off, "the fake's identity changes no shipped behavior");
  assert.deepEqual(claudePermissions(manifest, {}, { agentIdentityProviders: ["fake-forge"] }), claudePermissions(manifest, {}, { agentIdentityProviders: [] }));
  assert.equal(renderCodexRules(manifest, {}, { agentIdentityProviders: ["fake-forge"] }), renderCodexRules(manifest, {}, { agentIdentityProviders: [] }));
  console.log("✓ A host-tagged identity bucket follows only its own provider in the Claude and Codex renders.");

  // The manifest-only list (for modules the adapters themselves import) names exactly the shipped
  // providers, and every forge module loads as a program's first import, so no module the
  // adapters reach imports the registry back.
  const { SHIPPED_FORGE_MANIFESTS } = await import("../../modules/forge/manifests.mjs");
  assert.deepEqual(SHIPPED_FORGE_MANIFESTS, listForgeProviders().map((provider) => provider.manifest));
  const forgeModules = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
    ? forgeModules(path.join(dir, entry.name))
    : entry.name.endsWith(".mjs") ? [path.join(dir, entry.name)] : []));
  for (const file of forgeModules(path.join(repoRoot, "modules", "forge"))) {
    const loaded = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(file).href)})`], { encoding: "utf8" });
    assert.equal(loaded.status, 0, `${path.relative(repoRoot, file)} loads on its own: ${loaded.stderr}`);
  }
  console.log("✓ Every forge module loads as the first import, and the manifest list matches the registry.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
