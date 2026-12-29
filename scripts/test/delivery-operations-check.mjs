import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { readBodyFile, scratchRoots as scratchBodyRoots } from "../cli/guarded-file.mjs";
import { updatePullRequest } from "../../modules/delivery/operations.mjs";
import { requestReviews, reviewBadges } from "../../modules/delivery/review-requests.mjs";

// These fixtures use a local bare repository as their remote, which RoboRepo's own Git transfers
// refuse outside a check.
process.env.ROBOREPO_ALLOW_LOCAL_GIT_REMOTES = "1";

// pr-body accepts only fixed system temp roots, so on POSIX the fixture uses /tmp rather than a
// $TMPDIR that may point elsewhere.
const root = fs.mkdtempSync(path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "roborepo-delivery-"));
const cli = fileURLToPath(new URL("../cli/main.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
isolateGitConfig(root);

try {
  const source = path.join(root, "source");
  const checkout = path.join(root, "checkout");
  git(root, "init", "-b", "main", source);
  git(source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "Initial");
  git(root, "clone", source, checkout);
  git(checkout, "branch", "sentinel");
  const initial = git(checkout, "rev-parse", "HEAD");

  git(source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "Advance");
  const latest = git(source, "rev-parse", "HEAD");
  git(source, "tag", "remote-tag");
  git(checkout, "config", "--add", "remote.origin.fetch", "+refs/heads/main:refs/heads/sentinel");
  git(checkout, "config", "fetch.pruneTags", "true");
  git(checkout, "config", "remote.origin.tagOpt", "--tags");
  git(checkout, "tag", "local-tag");
  passed(delivery(checkout, ["fetch", "origin"]));
  assert.equal(git(checkout, "rev-parse", "refs/remotes/origin/main"), latest);
  assert.equal(git(checkout, "rev-parse", "refs/heads/sentinel"), initial);
  assert.equal(git(checkout, "tag", "--list"), "local-tag");

  for (const args of [["--all"], ["origin", "--tags"], ["origin", "main:sentinel"], [source]]) {
    refused(delivery(checkout, ["fetch", ...args]), /remote|usage/i);
  }
  refused(delivery(checkout, ["fetch", "missing"]), /Unknown configured remote: missing/);
  refused(delivery(checkout, ["fetch", "a..b"]), /Remote name "a\.\.b" is not a valid tracking-ref namespace/);
  assert.match(delivery(checkout, ["fetch", "-bad"]).stderr, /remote name, got "-bad"/, "an invalid remote name is quoted in the refusal");
  const urlArgument = delivery(checkout, ["fetch", "https://u:ghp_argSecret@github.com/x/y"]);
  assert.match(urlArgument.stderr, /non-name value \(not printed\)/);
  assert.ok(!urlArgument.stderr.includes("ghp_argSecret"), "a URL passed as the remote is never echoed");
  git(checkout, "remote", "add", "unreachable", path.join(root, "ghp_fetchPathSecret", "missing.git"));
  const failedFetch = delivery(checkout, ["fetch", "unreachable"]);
  refused(failedFetch, /Fetch from remote unreachable failed/);
  assert.ok(!failedFetch.stderr.includes("ghp_fetchPathSecret"), "a failed fetch never prints the remote URL");
  assert.doesNotMatch(failedFetch.stderr, /sandbox/, "an ordinary fetch failure is not blamed on a sandbox");
  git(checkout, "remote", "remove", "unreachable");
  if (process.platform !== "win32") {
    // A sandbox that keeps .git read-only fails the fetch with EPERM on a ref lock. A stand-in git
    // reproduces that stderr, so the refusal must name the sandbox without quoting Git's output.
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const sandboxBin = path.join(root, "sandbox-bin");
    fs.mkdirSync(sandboxBin);
    fs.writeFileSync(path.join(sandboxBin, "git"), [
      "#!/bin/sh",
      'for arg in "$@"; do if [ "$arg" = fetch ]; then',
      `  echo "error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/ghp_lockPathSecret/main.lock': Operation not permitted" >&2`,
      "  exit 255",
      "fi; done",
      `exec "${realGit}" "$@"`,
      "",
    ].join("\n"), { mode: 0o755 });
    const sandboxed = delivery(checkout, ["fetch", "origin"], { PATH: `${sandboxBin}${path.delimiter}${process.env.PATH}` });
    refused(sandboxed, /Fetch from remote origin failed .*Git could not write this repo's \.git directory, which a sandbox causes: run the same command again outside the sandbox$/m);
    assert.ok(!sandboxed.stderr.includes("ghp_lockPathSecret"), "a sandboxed fetch failure never quotes Git's output");
  }
  console.log("✓ Guarded fetch refreshed origin/main and preserved local branches and tags.");

  git(checkout, "switch", "-c", "feature/check");
  git(checkout, "config", "branch.feature/check.remote", "origin");
  git(checkout, "config", "branch.feature/check.merge", "refs/heads/feature/check");
  git(checkout, "remote", "set-url", "origin", "git@github.com:example/project.git");
  const pr = {
    number: 42, headRefName: "feature/check", headRefOid: initial, baseRefName: "main",
    isCrossRepository: false, isDraft: true, state: "OPEN", url: "https://github.com/example/project/pull/42",
  };
  const run = {
    databaseId: 73, headBranch: "feature/check", headSha: initial, status: "completed", conclusion: "failure",
    url: "https://github.com/example/project/actions/runs/73",
  };
  if (process.platform === "win32") {
    console.log("skip: fake gh executable checks require a POSIX executable fixture");
  } else {
    const gh = createFakeGh();
    const repository = { defaultBranchRef: { name: "main" }, nameWithOwner: "example/project", url: "https://github.com/example/project" };
    const runDelivery = (args, prs = [pr], workflow = run, configChange = null, repo = repository, extraEnv = {}) => {
      fs.writeFileSync(gh.log, "");
      return delivery(checkout, args, {
        ...extraEnv,
        PATH: `${gh.dir}${path.delimiter}${process.env.PATH}`,
        FAKE_GH_LOG: gh.log,
        FAKE_GH_STATE: gh.state,
        FAKE_GH_REPO: JSON.stringify(repo),
        FAKE_GH_PRS: JSON.stringify(prs),
        FAKE_GH_RUN: JSON.stringify(workflow),
        FAKE_GH_CONFIG_CHANGE: JSON.stringify(configChange),
      });
    };
    const calls = () => fs.readFileSync(gh.log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

    const body = "--title=fake\nA multiline PR body with $(literal text)";
    const bodyFile = path.join(root, "body.md");
    fs.writeFileSync(bodyFile, body);
    passed(runDelivery(["pr-body", bodyFile]));
    assert.deepEqual(calls().at(-1), {
      args: ["pr", "edit", "42", "--repo", "github.com/example/project", "--body-file", "-"], input: body,
    });
    passed(runDelivery(["pr-ready"]));
    assert.deepEqual(calls().at(-1).args, ["pr", "ready", "42", "--repo", "github.com/example/project"]);
    // retry-ci returns once the host shows the new attempt, so the last call reads the run again.
    const reruns = () => calls().filter((call) => call.args[1] === "rerun").map((call) => call.args);
    const rerun = ["run", "rerun", "73", "--repo", "github.com/example/project", "--failed"];
    passed(runDelivery(["retry-ci", "73"]));
    assert.deepEqual(reruns(), [rerun]);
    assert.deepEqual(calls().at(-1).args.slice(0, 3), ["run", "view", "73"]);
    // A run that hit a time limit is restarted, whether the host says so or calls it cancelled.
    const jobs = (annotation) => ({ FAKE_GH_ANNOTATION: annotation });
    passed(runDelivery(["retry-ci", "73"], [pr], { ...run, conclusion: "timed_out" }));
    assert.equal(reruns().length, 1);
    passed(runDelivery(["retry-ci", "73"], [pr], { ...run, conclusion: "cancelled" }, null, repository, jobs("The job has exceeded the maximum execution time of 15m0s")));
    assert.equal(reruns().length, 1);
    refused(runDelivery(["retry-ci", "73"], [pr], { ...run, conclusion: "cancelled" }, null, repository, jobs("The operation was canceled.")), /run conclusion is cancelled, expected failure or a time limit/);
    assert.deepEqual(reruns(), [], "a run a person stopped is not restarted");
    // GitHub fails a run whose only trouble is a job with no machine; a cancelled one was also stopped by someone.
    refused(runDelivery(["retry-ci", "73"], [pr], { ...run, conclusion: "cancelled" }, null, repository, jobs("The job was not acquired by Runner of type hosted even after multiple attempts")), /run conclusion is cancelled/);
    assert.deepEqual(reruns(), [], "a job with no machine does not restart a run that was stopped");
    console.log("✓ retry-ci restarts a failed or timed-out run, waits for it to start, and leaves a cancelled one.");

    // request-review. The fake gh keeps the pull request's conversation in a state file: `pr view`
    // reads it, `pr comment` appends the request and the reviewer's configured reply.
    const summary = { author: "coderabbitai", viewerDidAuthor: false, createdAt: "2026-01-01T00:01:00Z",
      body: "<!-- coderabbit-ai-generated:v1 -->\n\n<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\nsummary" };
    const conversation = (patch = {}) => {
      fs.writeFileSync(gh.state, JSON.stringify({
        createdAt: "2026-01-01T00:00:30Z", commits: [{ oid: initial, committedDate: "2026-01-01T00:00:00Z" }],
        comments: [summary], reads: 0, reply: "started", ...patch,
      }));
    };
    const requestComments = () => calls().filter((call) => call.args[0] === "pr" && call.args[1] === "comment");
    const prView = ["pr", "view", "42", "--repo", "github.com/example/project", "--json", "comments,commits,createdAt,reviews",
      "--jq", "{comments, commits, createdAt, reviews: [.reviews[]? | {author, commit, submittedAt}]}"];
    conversation();
    let result = runDelivery(["request-review"]);
    assert.equal(passed(result), "CodeRabbit: review started\n");
    assert.deepEqual(calls().find((call) => call.args[0] === "pr" && call.args[1] === "view").args, prView);
    assert.deepEqual(requestComments(), [{ args: ["pr", "comment", "42", "--repo", "github.com/example/project", "--body-file", "-"], input: "@coderabbitai review" }]);
    result = runDelivery(["request-review"]);
    assert.equal(passed(result), "already requested: CodeRabbit: review started\n", "a second run reports the earlier outcome");
    assert.deepEqual(requestComments(), [], "a second run at the same head posts nothing");
    conversation({ reply: "rate-limited" });
    result = runDelivery(["request-review"]);
    assert.equal(passed(result), "CodeRabbit: rate-limited. Re-request it later with \"@coderabbitai review\"\n", "a rate limit exits 0");
    assert.equal(requestComments().length, 1);
    // A rerun at the same head asks again after a rate limit, and reports the new answer unprefixed.
    const setReply = (reply) => fs.writeFileSync(gh.state, JSON.stringify({ ...JSON.parse(fs.readFileSync(gh.state, "utf8")), reply }));
    setReply("started");
    result = runDelivery(["request-review"]);
    assert.equal(passed(result), "CodeRabbit: review started\n", "a rerun after a rate limit asks again");
    assert.equal(requestComments().length, 1, "exactly one new request");
    // So does a rerun after a request that went unanswered for the whole reply wait.
    conversation({ comments: [summary, { author: "codethings-agents", viewerDidAuthor: true, createdAt: "2026-01-01T00:02:00Z", body: "@coderabbitai review" }] });
    result = runDelivery(["request-review"]);
    assert.equal(passed(result), "CodeRabbit: review started\n", "a rerun after no answer asks again");
    assert.equal(requestComments().length, 1);
    conversation();
    refused(runDelivery(["request-review"], [{ ...pr, headRefOid: latest }]), /head commit is/);
    assert.deepEqual(requestComments(), [], "a pull request at another head gets no request");
    conversation({ failView: true });
    refused(runDelivery(["request-review"]), /GitHub could not be reached/);
    assert.deepEqual(requestComments(), [], "an unreachable host posts nothing");
    refused(runDelivery(["request-review", "--now"]), /usage/i);
    console.log("✓ request-review posted one request, reported the reply, and posted nothing at a head already asked.");

    // The waits, through the function with millisecond waits and the fake gh on PATH.
    const savedEnv = { PATH: process.env.PATH, FAKE_GH_LOG: process.env.FAKE_GH_LOG, FAKE_GH_STATE: process.env.FAKE_GH_STATE,
      FAKE_GH_REPO: process.env.FAKE_GH_REPO, FAKE_GH_PRS: process.env.FAKE_GH_PRS, FAKE_GH_RUN: process.env.FAKE_GH_RUN };
    Object.assign(process.env, { PATH: `${gh.dir}${path.delimiter}${savedEnv.PATH}`, FAKE_GH_LOG: gh.log, FAKE_GH_STATE: gh.state,
      FAKE_GH_REPO: JSON.stringify(repository), FAKE_GH_PRS: JSON.stringify([pr]) });
    try {
      const fast = { commentWaitMs: 2_000, replyWaitMs: 1_000, pollMs: 20 };
      const justOpened = () => new Date(Date.now() - 1_000).toISOString();
      fs.writeFileSync(gh.log, "");
      conversation({ createdAt: justOpened(), comments: [], summaryAfterReads: 3 });
      assert.deepEqual(await requestReviews(checkout, fast), ["CodeRabbit: review started"], "a new pull request waits for the reviewer's first comment");
      assert.equal(requestComments().length, 1);
      fs.writeFileSync(gh.log, "");
      conversation({ createdAt: justOpened(), comments: [] });
      assert.deepEqual(await requestReviews(checkout, fast), [], "no reviewer by the end of the first wait: nothing printed");
      assert.deepEqual(requestComments(), [], "and nothing posted");
      fs.writeFileSync(gh.log, "");
      conversation({ reply: "none" });
      assert.deepEqual(await requestReviews(checkout, fast), ["CodeRabbit: no answer within 1 s. Check the pull request"]);
      // A provider only this test knows: the command runs the list it is given and names none.
      const testReviewer = {
        id: "testbot", label: "TestBot", requestText: "@testbot please",
        assess: (comments) => (comments.some((comment) => comment.body === "@testbot please") ? { state: "requested", requestedAt: "2026-01-01T00:00:00Z" } : { state: "needed" }),
        classifyReply: () => "refused",
      };
      fs.writeFileSync(gh.log, "");
      conversation();
      assert.deepEqual(await requestReviews(checkout, { ...fast, providers: [testReviewer] }), ["TestBot: request not completed. Check the pull request"]);
      assert.deepEqual(requestComments().map((call) => call.input), ["@testbot please"]);

      // Title badges: read-only, for a review of the pull request at any commit, submitted or accepted.
      const badgesOf = async (...args) => (await reviewBadges(...args)).badges;
      conversation();
      await requestReviews(checkout, fast);
      fs.writeFileSync(gh.log, "");
      assert.deepEqual(await reviewBadges(checkout), { badges: ["🐇"], unreadReason: null }, "an accepted request shows the badge");
      assert.deepEqual(requestComments(), [], "reading badges posts nothing");
      conversation({ reply: "rate-limited" });
      await requestReviews(checkout, fast);
      assert.deepEqual(await badgesOf(checkout), [], "a rate-limited request shows no badge");
      conversation();
      assert.deepEqual(await badgesOf(checkout), [], "no request or review shows no badge");
      conversation({ reviews: [{ author: "coderabbitai", oid: initial }] });
      assert.deepEqual(await badgesOf(checkout), ["🐇"], "a submitted review shows the badge with no request answered");
      conversation({ reviews: [{ author: "coderabbitai", oid: initial }], commits: [] });
      assert.deepEqual(await badgesOf(checkout), ["🐇"], "a submitted review counts even when the commit list leaves the head out");
      conversation({ reviews: [{ author: "coderabbitai", oid: latest }] });
      assert.deepEqual(await badgesOf(checkout), ["🐇"], "a review on another commit still shows the badge");
      conversation({ comments: [] });
      assert.deepEqual(await badgesOf(checkout), [], "no reviewer installed shows no badge");
      assert.deepEqual(await badgesOf(checkout, { providers: [testReviewer] }), [], "a reviewer with no badge adds none");
      conversation({ reviews: [{ author: "coderabbitai", oid: initial }] });
      process.env.FAKE_GH_PRS = JSON.stringify([{ ...pr, headRefOid: latest }]);
      assert.deepEqual(await badgesOf(checkout), ["🐇"], "a pull request at another head than the local one keeps its badge");
      process.env.FAKE_GH_PRS = JSON.stringify([]);
      assert.deepEqual(await reviewBadges(checkout), { badges: [], unreadReason: null }, "no open pull request shows no badge, and is not an unread host");
      process.env.FAKE_GH_PRS = JSON.stringify([pr]);
      conversation({ failView: true });
      const unread = await reviewBadges(checkout);
      assert.deepEqual(unread.badges, [], "an unreachable host shows no badge");
      assert.equal(unread.unreadReason, "GitHub could not be reached", "and says the host was not read");
      console.log("✓ Review badges show for a review at any commit, fail open, and say when the host was not read.");

      // A rerun the host never shows as started is reported, so nobody waits on the old failure.
      Object.assign(process.env, { FAKE_GH_RUN: JSON.stringify(run), FAKE_GH_RERUN_SILENT: "1" });
      const silent = await updatePullRequest(checkout, "retry-ci", "73", { rerunWaitMs: 60, rerunPollMs: 20 });
      assert.match(silent, /has not shown it start after/);
      delete process.env.FAKE_GH_RERUN_SILENT;
      fs.writeFileSync(gh.log, "");
      assert.match(await updatePullRequest(checkout, "retry-ci", "73", { rerunWaitMs: 5_000, rerunPollMs: 20 }), /^retry-ci completed for/);
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    console.log("✓ request-review waited for a new pull request's reviewer, reported no answer, and ran a test-only provider.");

    for (const [patch, detail] of [
      [{ headRefName: "another-branch" }, /head branch is another-branch/], [{ headRefOid: latest }, /head commit is/],
      [{ isCrossRepository: true }, /another repository/], [{ url: "https://github.com/other/project/pull/42" }, /url is/],
      [{ state: "CLOSED" }, /state is CLOSED/], [{ baseRefName: "feature/check" }, /base branch/],
      [{ number: 0, url: "https://github.com/example/project/pull/0" }, /number 0 is not a valid pull request number/],
    ]) {
      const result = runDelivery(["pr-ready"], [{ ...pr, ...patch }]);
      refused(result, /pull request/i);
      assert.match(result.stderr, detail, "the refusal names the mismatched pull request field");
      assert.equal(calls().length, 2, "refusal stops before mutation");
    }
    // The repository's own CLI file sits outside the temp directory, as a secret file would.
    const linkedBody = path.join(root, "linked-body.md");
    fs.symlinkSync(cli, linkedBody);
    for (const outside of [cli, linkedBody]) {
      const result = runDelivery(["pr-body", outside]);
      refused(result, /PR body file must be inside a system temp directory/);
      assert.ok(!result.stderr.includes(cli), "a refused body file path is never printed");
      assert.deepEqual(calls(), [], "a body file outside temp stops before any GitHub call");
    }
    const missingBody = runDelivery(["pr-body", path.join(root, "ghp_bodySecret.md")]);
    refused(missingBody, /PR body file was not found \(path not printed\)/);
    assert.ok(!missingBody.stderr.includes("ghp_bodySecret"));
    // $TMPDIR is not a trusted temp root: pointing it at the CLI's own folder still refuses.
    const widenedTemp = delivery(checkout, ["pr-body", cli], { TMPDIR: path.dirname(cli), TEMP: path.dirname(cli), TMP: path.dirname(cli) });
    refused(widenedTemp, /PR body file must be inside a system temp directory/);
    refused(runDelivery(["pr-body", root]), /PR body file must be a regular file/);
    // A FIFO is opened without blocking and refused as not a regular file.
    const fifo = path.join(root, "body.fifo");
    passed(spawnSync("mkfifo", [fifo], { encoding: "utf8" }));
    refused(runDelivery(["pr-body", fifo]), /PR body file must be a regular file/);
    // Temp-directory credential files stay under the same denylist the Read tool enforces.
    const secretDir = path.join(root, "ghp_secretDir");
    fs.mkdirSync(path.join(secretDir, "keys"), { recursive: true });
    const secretFiles = [".env", ".env.production", ".env.preview.local", "deploy.pem", "keys/id_ed25519"]
      .map((name) => path.join(secretDir, name));
    for (const file of secretFiles) fs.writeFileSync(file, "ghp_secretValue");
    const linkedSecret = path.join(root, "linked-secret.md");
    fs.symlinkSync(secretFiles[0], linkedSecret);
    for (const file of [...secretFiles, linkedSecret]) {
      const result = runDelivery(["pr-body", file]);
      refused(result, /matches the read-secrets credential denylist \(path not printed\)/);
      assert.ok(!result.stderr.includes("ghp_secretDir"), "a denied body file path is never printed");
      assert.deepEqual(calls(), [], "a denied body file stops before any GitHub call");
    }
    // Home-anchored patterns (`~/.ssh/**`) resolve against the runtime home, here inside temp.
    const home = path.join(root, "home");
    fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
    const homeKey = path.join(home, ".ssh", "deploy-key.md");
    fs.writeFileSync(homeKey, "ghp_secretValue");
    const homeSecret = delivery(checkout, ["pr-body", homeKey], { HOME: home, USERPROFILE: home });
    refused(homeSecret, /matches the read-secrets credential denylist \(path not printed\)/);
    // The agent scratch store is a body location too, since the Temporary Files rule sends agents
    // there instead of /tmp. Only the account's own home counts: a $HOME override pointing at a
    // folder outside every temp root (the checkout's ignored .tmp/) must not make its scratch
    // folder, or a link standing in for one, acceptable.
    const ignoredTmp = path.join(repoRoot, ".tmp");
    const madeIgnoredTmp = !fs.existsSync(ignoredTmp);
    fs.mkdirSync(ignoredTmp, { recursive: true });
    const outsideHome = fs.mkdtempSync(path.join(ignoredTmp, "delivery-home-"));
    try {
      const scratchRoot = path.join(outsideHome, ".roborepo", "scratch");
      const scratchBody = path.join(scratchRoot, "gy8ncs9u", "body.md");
      fs.mkdirSync(path.dirname(scratchBody), { recursive: true });
      fs.writeFileSync(scratchBody, body);
      const scratchRoots = scratchBodyRoots(outsideHome);
      assert.deepEqual(scratchRoots, [fs.realpathSync(scratchRoot)], "a home's real scratch folder is a body root");
      // The read itself, through the location check, with that home's scratch folder as the only
      // root: a scratch body is read, and a file elsewhere in the state root is refused.
      assert.equal(readBodyFile(scratchBody, { roots: scratchRoots }), body, "a body in the scratch folder is read");
      const stateBody = path.join(outsideHome, ".roborepo", "telemetry", "body.md");
      fs.mkdirSync(path.dirname(stateBody), { recursive: true });
      fs.writeFileSync(stateBody, body);
      assert.throws(() => readBodyFile(stateBody, { roots: scratchRoots }), /inside a system temp directory or the scratch folder/,
        "a body elsewhere in ~/.roborepo/ is refused");
      const homeEnv = { HOME: outsideHome, USERPROFILE: outsideHome };
      refused(runDelivery(["pr-body", scratchBody], [pr], run, null, repository, homeEnv), /inside a system temp directory or the scratch folder/);
      assert.deepEqual(calls(), [], "an overridden $HOME does not widen the body locations");
      // A scratch folder replaced by a link to the checkout is ignored, not followed.
      fs.rmSync(scratchRoot, { recursive: true });
      fs.symlinkSync(repoRoot, scratchRoot);
      assert.deepEqual(scratchBodyRoots(outsideHome), [], "a linked scratch folder is not a body root");
      refused(runDelivery(["pr-body", path.join(repoRoot, "package.json")], [pr], run, null, repository, homeEnv), /inside a system temp directory or the scratch folder/);
    } finally {
      fs.rmSync(outsideHome, { recursive: true, force: true });
      // Non-recursive: another task may have put files in .tmp since this test made it.
      if (madeIgnoredTmp) {
        try {
          fs.rmdirSync(ignoredTmp);
        } catch {
          // Not empty any more; leave it.
        }
      }
    }
    const template = path.join(secretDir, ".env.example");
    fs.writeFileSync(template, "PLACEHOLDER=1");
    passed(runDelivery(["pr-body", template]));
    if (process.getuid?.() !== 0) {
      const unreadable = path.join(secretDir, "unreadable.md");
      fs.writeFileSync(unreadable, "body", { mode: 0o000 });
      const result = runDelivery(["pr-body", unreadable]);
      refused(result, /PR body file could not be read \(EACCES; path not printed\)/);
      assert.ok(!result.stderr.includes("ghp_secretDir"), "a read error never prints the path");
    }
    refused(runDelivery(["pr-body", bodyFile], [pr, { ...pr, number: 43, url: "https://github.com/example/project/pull/43" }]), /one open pull request for feature\/check, found 2/);
    for (const [patch, detail] of [
      [{ headSha: latest }, /run commit is/], [{ headBranch: "another-branch" }, /run branch is another-branch/],
      [{ databaseId: 74 }, /run id is 74/], [{ conclusion: "success" }, /run conclusion is success/],
      [{ status: "in_progress" }, /run status is in_progress/], [{ url: "https://github.com/other/project/actions/runs/73" }, /run url is/],
    ]) {
      const result = runDelivery(["retry-ci", "73"], [pr], { ...run, ...patch });
      refused(result, /run/i);
      assert.match(result.stderr, detail, "the refusal names the mismatched run field");
      assert.equal(calls().length, 3, "refusal stops before rerun");
    }
    for (const args of [["pr-ready", "42"], ["pr-body", bodyFile, "--title"], ["retry-ci", "--failed"], ["retry-ci", "73", "--debug"]]) {
      refused(runDelivery(args), /usage/i);
      assert.deepEqual(calls(), []);
    }

    git(checkout, "remote", "add", "replacement", "git@github.com:example/project.git");
    for (const [key, changed, original, reported] of [
      ["remote.origin.url", "https://github.com/example/project.git", "git@github.com:example/project.git", /validation: fetchUrls, pushUrls$/m],
      ["remote.origin.pushurl", "https://github.com/example/project.git", null, /validation: pushUrls$/m],
      ["branch.feature/check.remote", "replacement", "origin", /validation: remote$/m],
      // A changed merge ref fails the re-read's own upstream check, which names it.
      ["branch.feature/check.merge", "refs/heads/another-branch", "refs/heads/feature/check", /Upstream must name the current branch: refs\/heads\/another-branch/],
    ]) {
      const result = runDelivery(["pr-ready"], [pr], run, [key, changed]);
      assert.equal(result.status, 1, result.stderr || result.stdout);
      assert.match(result.stderr, reported, `the refusal names the changed ${key}`);
      assert.equal(calls().length, 2, "changed upstream configuration stops before mutation");
      if (original === null) git(checkout, "config", "--unset", key);
      else git(checkout, "config", key, original);
    }

    const secret = "ghp_deliveryCheckSecret";
    git(checkout, "config", "branch.feature/check.merge", `https://x-access-token:${secret}@github.com/example/project`);
    const credentialedMerge = runDelivery(["pr-ready"]);
    refused(credentialedMerge, /Upstream must name the current branch: a non-ref value \(not printed\)/);
    assert.ok(!credentialedMerge.stderr.includes(secret), "a refusal never prints a credentialed merge setting");
    git(checkout, "config", "branch.feature/check.merge", "refs/heads/feature/check");
    git(checkout, "config", "--add", "branch.feature/check.merge", "refs/heads/feature/check");
    refused(runDelivery(["pr-ready"]), /Upstream must name the current branch: 2 merge values/);
    git(checkout, "config", "--unset-all", "branch.feature/check.merge");
    refused(runDelivery(["pr-ready"]), /Upstream must name the current branch: none configured/);
    git(checkout, "config", "branch.feature/check.merge", "refs/heads/feature/check");

    git(checkout, "config", "branch.feature/check.remote", `/srv/${secret}/repo.git`);
    const pathRemote = runDelivery(["pr-ready"]);
    refused(pathRemote, /remote name, got a URL, path, or other non-name value \(not printed\)/);
    assert.ok(!pathRemote.stderr.includes(secret), "a refusal never prints a path-valued remote");
    git(checkout, "config", "--unset", "branch.feature/check.remote");
    refused(runDelivery(["pr-ready"]), /No branch\.feature\/check\.remote is configured/);
    git(checkout, "config", "branch.feature/check.remote", "origin");
    git(checkout, "config", "--add", "branch.feature/check.remote", "origin");
    refused(runDelivery(["pr-ready"]), /Multiple branch\.feature\/check\.remote values are configured/);
    git(checkout, "config", "--unset-all", "branch.feature/check.remote");
    git(checkout, "config", "branch.feature/check.remote", "origin");
    git(checkout, "switch", "--detach");
    refused(runDelivery(["pr-ready"]), /HEAD is detached/);
    const outsideRepository = delivery(gh.dir, ["pr-ready"], { GIT_CEILING_DIRECTORIES: root });
    refused(outsideRepository, /not a git repository/i);
    assert.doesNotMatch(outsideRepository.stderr, /detached/, "only a detached HEAD is reported as detached");
    git(checkout, "switch", "feature/check");
    assert.deepEqual(calls(), [], "configuration refusals stop before any GitHub call");
    for (const url of [
      `https://x-access-token:${secret}@github.com/example/project.git`,
      `https://me@example.com:${secret}@github.com/example/project.git`,
      ` https://user:${secret}/x@github.com/example/project.git`,
    ]) {
      git(checkout, "remote", "set-url", "origin", url);
      const credentialed = runDelivery(["pr-ready"]);
      refused(credentialed, /Remote origin .*fetch URL is not one GitHub repository URL/);
      assert.ok(!credentialed.stderr.includes(secret), "a refusal never prints remote URL credentials");
      assert.deepEqual(calls(), []);
    }
    git(checkout, "remote", "set-url", "origin", "file://github.com/example/project.git");
    refused(runDelivery(["pr-ready"]), /remote|repository/i);
    assert.deepEqual(calls(), []);
    git(checkout, "remote", "set-url", "origin", "git@github.com:example/project.git");
    git(checkout, "switch", "main");
    refused(runDelivery(["pr-ready"]), /current branch main is the default branch/);
    assert.equal(calls().length, 1);
    git(checkout, "switch", "feature/check");
    for (const [patch, detail] of [
      [{ url: "https://github.com/other/project" }, /repository url is https:\/\/github\.com\/other\/project/],
      [{ nameWithOwner: "other/project" }, /repository is other\/project, expected example\/project/],
      [{ defaultBranchRef: null }, /repository reports no default branch/],
    ]) {
      refused(runDelivery(["pr-ready"], [pr], run, null, { ...repository, ...patch }), detail);
      assert.equal(calls().length, 1, "a repository mismatch stops before listing pull requests");
    }
    git(checkout, "config", "remote.origin.pushurl", "git@github.com:other/project.git");
    refused(runDelivery(["pr-ready"]), /its push URL names a different repository than its fetch URL/);
    assert.deepEqual(calls(), []);
    git(checkout, "config", "remote.origin.pushurl", `https://x-access-token:${secret}@github.com/example/project.git`);
    const credentialedPush = runDelivery(["pr-ready"]);
    refused(credentialedPush, /its push URL is not one GitHub repository URL/);
    assert.ok(!credentialedPush.stderr.includes(secret), "a refusal never prints push URL credentials");
    assert.deepEqual(calls(), []);
    console.log("✓ GitHub guards accepted the current PR head and refused mismatched PRs and stale runs.");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

function git(cwd, ...args) {
  return passed(spawnSync("git", args, { cwd, encoding: "utf8" })).trim();
}

function delivery(cwd, args, env = {}) {
  return spawnSync(process.execPath, [cli, "delivery", ...args], {
    cwd, env: { ...process.env, ...env }, encoding: "utf8",
  });
}

function passed(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

function refused(result, pattern) {
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stderr, pattern);
}

function createFakeGh() {
  const dir = path.join(root, "bin");
  const log = path.join(root, "gh.log");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const input = args.includes("--body-file") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, input }) + "\\n");
if (args[0] === "repo" && args[1] === "view") process.stdout.write(process.env.FAKE_GH_REPO);
if (args[0] === "pr" && args[1] === "list") {
  const change = JSON.parse(process.env.FAKE_GH_CONFIG_CHANGE || "null");
  if (change) {
    const { spawnSync } = require("node:child_process");
    const result = spawnSync("git", ["config", ...change], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
  }
  process.stdout.write(process.env.FAKE_GH_PRS);
}
// A rerun shows as a new attempt from the read after it, unless the test keeps it from showing.
if (args[0] === "run" && args[1] === "view") {
  const reran = fs.readFileSync(process.env.FAKE_GH_LOG, "utf8").includes('["run","rerun"') && !process.env.FAKE_GH_RERUN_SILENT;
  process.stdout.write(JSON.stringify({ attempt: reran ? 2 : 1, ...JSON.parse(process.env.FAKE_GH_RUN) }));
}
if (args[0] === "api" && args.at(-1).includes("/jobs?")) process.stdout.write(JSON.stringify({ jobs: [{ id: 701, conclusion: "cancelled" }] }));
if (args[0] === "api" && args.at(-1).includes("/check-runs/701/annotations?")) {
  // The annotation that matters is on the second page.
  process.stdout.write(JSON.stringify(args.at(-1).endsWith("page=1") ? Array(100).fill({ message: "a warning" }) : [{ message: process.env.FAKE_GH_ANNOTATION }]));
}
const readState = () => JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, "utf8"));
const writeState = (state) => fs.writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(state));
if (args[0] === "pr" && args[1] === "view") {
  const state = readState();
  if (state.failView) {
    process.stderr.write("error connecting to api.github.com\\n");
    process.exit(1);
  }
  state.reads += 1;
  const summarized = state.comments.some((comment) => comment.author === "coderabbitai");
  if (state.summaryAfterReads && state.reads >= state.summaryAfterReads && !summarized) {
    state.comments.push({ author: "coderabbitai", viewerDidAuthor: false, createdAt: new Date().toISOString(),
      body: "<!-- This is an auto-generated comment: summarize by coderabbit.ai -->" });
  }
  writeState(state);
  process.stdout.write(JSON.stringify({
    createdAt: state.createdAt, commits: state.commits, reviews: (state.reviews || []).map(({ author, oid }) => ({ author: { login: author }, commit: { oid }, submittedAt: "2026-01-01T00:05:00Z" })),
    comments: state.comments.map(({ author, ...comment }) => ({ ...comment, author: { login: author } })),
  }));
}
if (args[0] === "pr" && args[1] === "comment") {
  const state = readState();
  // The fake reviewer replies a second after a request, so a new request posted sooner is placed
  // after the last comment, as the host's real order would have it.
  const at = Math.max(Date.now(), ...state.comments.map((comment) => Date.parse(comment.createdAt) + 1000));
  state.comments.push({ author: "codethings-agents", viewerDidAuthor: true, createdAt: new Date(at).toISOString(), body: input });
  const summaries = { started: "Action performed", "rate-limited": "Action not completed</summary>Review rate limited.<summary>" };
  if (summaries[state.reply]) {
    state.comments.push({ author: "coderabbitai", viewerDidAuthor: false, createdAt: new Date(at + 1000).toISOString(),
      body: "<!-- CodeRabbit review command invocation: v2:0 -->\\n<details>\\n<summary>" + summaries[state.reply] + "</summary>" });
  }
  writeState(state);
}
`, { mode: 0o755 });
  return { dir, log, state: path.join(root, "gh-state.json") };
}
