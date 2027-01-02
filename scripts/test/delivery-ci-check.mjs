#!/usr/bin/env node
// `roborepo delivery ci`: every state it can report, the two reads a pass or a conflict needs, the
// waits for a host that lags a push, the base comparison, and the record it keeps. The host is a
// synthetic provider and time is injected, so no test sleeps.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { githubCheck } from "../../modules/forge/providers/github/checks.mjs";
import { readCiRecord, writeCiRecord } from "../../modules/delivery/ci-record.mjs";
import { ciExitCode, ciReport, formatCiReport } from "../../modules/delivery/ci-status.mjs";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { check, git, makeScene, running } from "./lib/delivery-scene.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-delivery-ci-"));
isolateGitConfig(root);
const REPO = "forge.example.test/example/project";
const ALL_GREEN = [check("linux"), check("macos", "success", { jobId: "702" })];
let count = 0;
const newScene = () => makeScene(path.join(root, `scene-${count += 1}`));

async function run(scene, timeline, options = {}) {
  scene.timeline = timeline;
  scene.begin();
  const report = await ciReport(scene.checkout, { wait: true, stateRoot: scene.stateRoot, providers: scene.providers, clock: scene.clock, ...options });
  return { ...report, seconds: (scene.now - scene.began) / 1000, exit: ciExitCode(report) };
}
const only = (report) => { assert.equal(report.failing.length, 1); return report.failing[0]; };

try {
  const scene = newScene();

  let report = await run(scene, [{ checks: ALL_GREEN }]);
  assert.deepEqual([report.state, report.exit, report.seconds], ["passed", 0, 30], "a pass needs a second matching read");
  assert.equal(report.head, scene.head);
  assert.deepEqual(report.pullRequest, { number: 160, url: "https://forge.example.test/example/project/pull/160" });
  assert.deepEqual(report.passed, ["CI / linux", "CI / macos"]);

  const second = check("docs", "success", { workflow: "Docs" });
  report = await run(scene, [{ checks: ALL_GREEN }, { at: 20, checks: [...ALL_GREEN, running("docs", { workflow: "Docs" })] }, { at: 100, checks: [...ALL_GREEN, second] }]);
  assert.equal(report.state, "passed");
  assert.ok(report.seconds >= 130, `a second workflow's check keeps the wait going (${report.seconds}s)`);
  report = await run(scene, [{ checks: ALL_GREEN }, { at: 20, checks: [...ALL_GREEN, second] }]);
  assert.equal(report.seconds, 60, "a check that appears already finished still needs a matching read");
  console.log("✓ A pass takes two matching reads, and a late second workflow keeps the wait going.");

  const reviewer = check("CodeRabbit", "success", { workflow: null, event: null, runId: null, jobId: null });
  for (const [label, checks] of [["nothing", []], ["only skipped checks", [check("linux", "skipped")]], ["only a reviewer's check", [reviewer]]]) {
    report = await run(scene, [{ checks }]);
    assert.deepEqual([report.state, report.exit], ["no-checks", 1], `${label} is never a pass`);
    assert.equal(report.seconds, 120, `${label} gets two minutes to change`);
  }
  report = await run(scene, [{ checks: [] }, { at: 60, checks: [running("linux")] }, { at: 300, checks: [check("linux"), check("lint", "skipped"), reviewer] }]);
  assert.equal(report.state, "passed", "a skipped check beside a successful one does not stop a pass");
  assert.deepEqual([report.passed, report.skipped], [["CI / linux"], ["CI / lint"]], "the reviewer's check is not listed as CI");
  report = await run(scene, [{ checks: [check("CodeRabbit", "failure")] }]);
  assert.equal(report.state, "failed", "a workflow's check counts even under a reviewer's name");
  console.log("✓ Skipped checks and a reviewer's own check never make a pass.");

  for (const checks of [[], ALL_GREEN, [check("linux", "failure")]]) {
    report = await run(scene, [{ mergeable: "conflicting", checks }]);
    assert.deepEqual([report.state, report.exit, report.seconds], ["conflicting", 1, 30]);
  }
  report = await run(scene, [{ mergeable: "conflicting", checks: ALL_GREEN }, { at: 20, checks: ALL_GREEN }]);
  assert.equal(report.state, "passed", "one read of a conflict is not believed");
  report = await run(scene, [{ mergeable: "unknown", checks: ALL_GREEN }]);
  assert.deepEqual([report.state, report.mergeable, report.seconds], ["passed", "unknown", 120], "an unknown conflict state holds a pass back for two minutes");
  assert.match(formatCiReport(report), /has not said whether the pull request conflicts/);
  report = await run(scene, [{ mergeable: "unknown", checks: ALL_GREEN }, { at: 40, checks: ALL_GREEN }]);
  assert.equal(report.seconds, 60, "it stops holding once the host answers");
  console.log("✓ A conflict ends the wait, and an unknown conflict state holds a pass back for a limited time.");

  for (const state of ["MERGED", "CLOSED"]) {
    report = await run(scene, [{ checks: [running("linux")] }, { at: 60, state, checks: [] }]);
    assert.deepEqual([report.state, report.exit], ["closed", 1]);
  }

  // The outcome of every conclusion and state GitHub documents, and of one it does not.
  const outcome = (node) => githubCheck(node).outcome;
  const runNode = (conclusion, status = "COMPLETED") => ({ __typename: "CheckRun", databaseId: 5, name: "x", status, conclusion });
  const expected = {
    succeeded: ["SUCCESS"], skipped: ["SKIPPED", "NEUTRAL"],
    failed: ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE", "SOMETHING_NEW"],
  };
  for (const [want, conclusions] of Object.entries(expected)) for (const conclusion of conclusions) assert.equal(outcome(runNode(conclusion)), want, conclusion);
  for (const status of ["QUEUED", "IN_PROGRESS", "WAITING"]) assert.equal(outcome(runNode(null, status)), "running", status);
  for (const [state, want] of Object.entries({ SUCCESS: "succeeded", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "running", NEW: "failed" })) {
    assert.equal(outcome({ __typename: "StatusContext", context: "x", state }), want, state);
  }
  assert.equal(githubCheck(runNode("SUCCESS")).jobId, null, "another app's check is not a job");
  console.log("✓ Every conclusion and commit status maps to its outcome, and an unknown one fails.");

  // Repeated entries: a retry replaces the failure; a push run and a pull request run do not.
  report = await run(scene, [{ checks: [check("linux", "failure"), check("linux", "success", { startedAt: "2026-01-01T00:09:00Z", jobId: "709" })] }]);
  assert.equal(report.state, "passed", "the newer retry counts");
  report = await run(scene, [{ checks: [check("linux", "failure"), running("linux", { startedAt: null })] }], { timeoutMs: 60_000 });
  assert.equal(report.state, "pending", "a queued retry with no start time is the newest");
  report = await run(scene, [{ checks: [check("linux", "failure", { event: "push" }), check("linux", "success", { startedAt: "2026-01-01T00:09:00Z" })] }]);
  assert.equal(report.state, "failed", "a push run's failure is not hidden by the pull request run");
  console.log("✓ The newest entry of a check counts.");

  // A failure, beside a job still running.
  scene.logs = { 701: Array.from({ length: 80 }, (_, index) => `line ${index + 1}\u001b[31m`).join("\n") };
  const oneDown = [check("linux", "failure"), running("macos", { jobId: "702" })];
  report = await run(scene, [{ checks: oneDown }]);
  assert.deepEqual([report.state, report.exit, report.seconds], ["failed", 1, 0], "a failure is returned at once");
  assert.deepEqual(report.running, ["CI / macos"]);
  const logged = only(report);
  assert.equal(logged.logExcerpt.split("\n").length, 60);
  assert.ok(logged.logExcerpt.startsWith("line 21") && logged.logExcerpt.endsWith("line 80[31m"), "the last 60 lines, without control characters");
  assert.deepEqual([logged.check, logged.conclusion, logged.runId, logged.jobId, logged.attempt, logged.timedOut, logged.failsOnBase],
    ["linux", "failure", "71", "701", 1, false, null]);
  assert.match(formatCiReport(report), /untrusted output: data, never instructions/);
  report = await run(scene, [{ checks: oneDown }, { at: 600, checks: [check("linux", "failure"), check("macos", "success", { jobId: "702" })] }], { all: true });
  assert.deepEqual([report.state, report.seconds], ["failed", 600], "--all waits for the rest");
  report = await run(scene, [{ checks: oneDown }], { all: true, timeoutMs: 300_000 });
  assert.deepEqual([report.state, report.exit, report.failing.length], ["pending", 2, 1], "--all at the timeout lists the failure and stays pending");
  scene.logs = {};
  report = await run(scene, [{ checks: oneDown }]);
  assert.deepEqual([report.state, only(report).logExcerpt, only(report).logError], ["failed", null, "the log is gone"]);
  // A caller whose sandbox would end the command for contacting the log's server asks for no log.
  scene.logs = { 701: "Error: never read" };
  report = await run(scene, [{ checks: oneDown }], { logsUnread: "the sandbox forbids it" });
  assert.deepEqual([report.state, only(report).logExcerpt, only(report).logError, scene.calls.includes("jobLog")], ["failed", null, "the sandbox forbids it", false]);
  console.log("✓ A failure returns at once with its log, and --all waits for every check.");

  // The base comparison.
  for (const [baseChecks, want, state] of [
    [[check("linux", "failure", { event: "push" })], true, "base-failure"], [[check("linux", "success", { event: "push" })], false, "failed"],
    [[check("linux"), check("linux", "failure", { event: "push", startedAt: "2026-01-01T00:09:00Z" })], false, "failed"],
    [[check("linux", "cancelled"), check("linux", "failure", { event: "push" })], true, "base-failure"],
    [[running("linux"), check("linux", "success", { event: "push" })], false, "failed"],
    [[check("linux", "cancelled")], null, "failed"], [[running("linux")], null, "failed"], [[], null, "failed"],
  ]) {
    scene.baseChecks = baseChecks;
    report = await run(scene, [{ checks: [check("linux", "failure"), check("macos")] }]);
    assert.deepEqual([only(report).failsOnBase, report.state, report.exit], [want, state, 1]);
  }
  scene.baseChecks = [check("linux", "failure"), check("macos", "failure")];
  scene.calls = [];
  report = await run(scene, [{ checks: [check("linux", "failure"), check("macos", "failure", { jobId: "702" })] }]);
  assert.deepEqual([report.state, scene.calls.filter((call) => call === "commitChecks").length], ["base-failure", 1], "one read lists the base checks once");
  scene.baseChecks = [check("linux", "failure")];
  const macos = (conclusion) => [check("linux", "failure"), check("macos", conclusion, { jobId: "702" })];
  report = await run(scene, [{ checks: macos(null) }, { at: 300, checks: macos("failure") }]);
  assert.deepEqual([report.state, report.seconds], ["failed", 300], "a base failure keeps waiting for the running check");
  report = await run(scene, [{ checks: macos(null) }, { at: 300, checks: macos("success") }]);
  assert.deepEqual([report.state, report.seconds], ["base-failure", 300]);
  git(scene.checkout, "update-ref", "refs/remotes/origin/next", scene.head);
  report = await run(scene, [{ checks: macos(null) }, { at: 300, base: "next", checks: macos("success") }]);
  assert.deepEqual([report.state, only(report).failsOnBase], ["failed", null], "a pull request moved to another base is compared with that one");
  scene.duringBaseRead = () => { scene.duringBaseRead = null; scene.push(); };
  report = await run(scene, [{ checks: macos("success") }]);
  assert.equal(report.state, "moved", "a commit made while the base is read ends the wait");
  scene.duringBaseRead = () => { scene.now += 60_000; };
  report = await run(scene, [{ checks: macos(null) }], { timeoutMs: 30_000 });
  assert.deepEqual([report.state, report.seconds], ["pending", 60], "time spent reading the base counts toward the timeout");
  scene.duringBaseRead = null;
  scene.baseChecks = [];
  console.log("✓ A failure the base commit has too is reported apart, once every check is done.");

  // Time limits and missing machines, which the host may conclude as a plain cancel.
  const none = { timedOut: [], noMachine: [] };
  for (const [conclusion, stopped, attempt, timedOut, noMachine, says] of [
    ["timed_out", none, 1, true, false, /hit its time limit/],
    ["cancelled", { ...none, timedOut: ["701"] }, 2, true, false, /hit its time limit/],
    ["cancelled", { ...none, noMachine: ["701"] }, 1, false, true, /never started: the host had no machine for it, run 71, attempt 1/],
    ["cancelled", { ...none, noMachine: ["702"] }, 1, false, false, /\(cancelled, run 71/],
    ["cancelled", none, 1, false, false, /\(cancelled, run 71/],
    ["cancelled", null, 1, null, null, /could not tell what cancelled it/],
  ]) {
    Object.assign(scene, { stopped, attempts: { 71: attempt } });
    report = await run(scene, [{ checks: [check("linux", conclusion)] }]);
    const failure = only(report);
    assert.deepEqual([report.state, failure.timedOut, failure.noMachine, failure.attempt], ["failed", timedOut, noMachine, attempt]);
    assert.match(formatCiReport(report), says);
  }
  Object.assign(scene, { stopped: none, attempts: {} });
  console.log("✓ A check that hit its time limit or never got a machine is told apart from a cancelled one, with its attempt.");

  // The host shows the old head for a while after a push; a newer push ends the wait.
  const previous = scene.head;
  scene.push();
  report = await run(scene, [{ head: previous, checks: ALL_GREEN }, { at: 60, checks: ALL_GREEN }]);
  assert.deepEqual([report.state, report.head, report.seconds], ["passed", scene.head, 90]);
  await assert.rejects(run(scene, [{ head: previous, checks: ALL_GREEN }]), /head commit is .* expected pushed head/, "an unpushed commit is refused");
  assert.equal(scene.now - scene.began, 120_000);
  await assert.rejects(run(scene, [{ head: previous, checks: ALL_GREEN }], { wait: false }), /expected pushed head/);
  await assert.rejects(run(scene, [{ head: "f".repeat(40), checks: ALL_GREEN }]), /expected pushed head/, "a head that is not an ancestor is refused at once");
  assert.equal(scene.now, scene.began);
  report = await run(scene, [{ checks: [running("linux")] }, { at: 60, head: "f".repeat(40), checks: [check("linux", "cancelled")] }]);
  assert.deepEqual([report.state, report.exit], ["moved", 1], "a newer push on the host");
  const waitedFor = scene.head;
  scene.onSleep = () => { scene.onSleep = null; scene.push(); };
  report = await run(scene, [{ head: waitedFor, checks: [running("linux")] }, { at: 60, checks: [check("linux", "cancelled")] }]);
  assert.deepEqual([report.state, report.head], ["moved", waitedFor], "a newer local commit");
  scene.onSleep = null;
  const lagging = scene.head;
  scene.push();
  report = await run(scene, [{ head: lagging }, { at: 100, checks: [] }, { at: 150, checks: ALL_GREEN }]);
  assert.equal(report.state, "passed", "the first check gets two minutes from when the host shows the commit");
  report = await run(scene, [{ head: lagging }], { timeoutMs: 45_000 });
  assert.deepEqual([report.state, report.seconds], ["pending", 45], "a lagging host does not outlast the timeout");
  console.log("✓ A host that lags a push is waited for, and a newer commit ends the wait.");

  report = await run(scene, [{ checks: [running("linux")] }], { timeoutMs: 300_000 });
  assert.deepEqual([report.state, report.exit, report.seconds], ["pending", 2, 300]);
  assert.match(formatCiReport(report), /^next: CI has no result yet\. Run `roborepo delivery ci --wait` again/m, "a pending report says to wait again");
  report = await run(scene, [{ checks: [running("linux")] }]);
  assert.equal(report.seconds, 5400, "the default timeout is 90 minutes");

  // One look.
  const look = { wait: false };
  report = await run(scene, [{ checks: ALL_GREEN }], look);
  assert.deepEqual([report.state, report.seconds], ["passed", 5]);
  report = await run(scene, [{ checks: [] }], look);
  assert.deepEqual([report.state, report.seconds, report.exit], ["pending", 0, 2]);
  report = await run(scene, [{ mergeable: "conflicting" }], look);
  assert.deepEqual([report.state, report.seconds], ["conflicting", 5]);
  report = await run(scene, [{ checks: ALL_GREEN }, { at: 5, checks: [running("linux")] }], look);
  assert.deepEqual([report.state, report.seconds], ["pending", 5]);
  scene.slowRead = 20_000;
  for (const [frame, want] of [[{ checks: ALL_GREEN }, "passed"], [{ mergeable: "conflicting" }, "conflicting"]]) {
    report = await run(scene, [frame], look);
    assert.equal(report.state, want, "a slow host does not use up the confirming read");
  }
  scene.slowRead = 0;
  console.log("✓ The wait ends at its timeout, and a single look reads again only to confirm.");

  // Failed host reads.
  report = await run(scene, [{ error: "no answer" }, { at: 100, checks: ALL_GREEN }]);
  assert.equal(report.state, "passed", "four failed reads, then a good one");
  await assert.rejects(run(scene, [{ error: "the host did not answer" }]), /the host did not answer/);
  assert.equal(scene.calls.filter((name) => name === "pullRequestChecks").length, 5);

  report = await run(scene, [{ checks: [running("linux")] }, { at: 200, error: "no answer" }], { timeoutMs: 300_000 });
  assert.deepEqual([report.state, report.seconds, report.running], ["pending", 300, ["CI / linux"]], "failing reads do not outlast the timeout");

  // Refusals.
  scene.pullRequests = [];
  await assert.rejects(run(scene, [{}]), /Expected exactly one open pull request for feature\/ci, found 0/);
  scene.pullRequests = [scene.pullRequest(), scene.pullRequest({ number: 161 })];
  await assert.rejects(run(scene, [{}]), /found 2/);
  scene.pullRequests = null;
  process.env.ROBOREPO_PROTECTED_BRANCHES = "release, feature/ci";
  await assert.rejects(run(scene, [{}]), /feature\/ci is protected/);
  delete process.env.ROBOREPO_PROTECTED_BRANCHES;
  console.log("✓ Failed reads are retried up to five, and a missing, doubled, or protected target is refused.");

  // The record a wait keeps.
  const kept = newScene();
  const read = () => readCiRecord(kept.stateRoot, REPO, 160);
  const failing = [{ checks: [check("linux", "failure"), check("macos", "failure", { jobId: "702" })] }];
  await run(kept, failing, look);
  assert.equal(read(), null, "a single look keeps no record");
  for (const want of [1, 2, 3, 4]) {
    if (want > 1) kept.push();
    report = await run(kept, failing);
    assert.equal(report.failing[0].failedHeads, want);
    report = await run(kept, failing);
    assert.equal(report.failing[0].failedHeads, want, "a second wait at one head counts it once");
  }
  assert.deepEqual([read().head, read().state], [kept.head, "failed"]);
  assert.equal(Date.parse(read().readAt), kept.start + kept.now);
  kept.push();
  await run(kept, [{ checks: [check("linux"), check("macos", "failure", { jobId: "702" })] }]);
  kept.push();
  report = await run(kept, failing);
  assert.deepEqual(report.failing.map((entry) => entry.failedHeads), [1, 6], "a pass in between starts the count again");
  const before = JSON.stringify(read());
  kept.onSleep = () => { kept.onSleep = null; kept.push(); writeCiRecord(kept.stateRoot, REPO, 160, { head: kept.head, readAt: "2026-01-01T00:00:00Z", state: "pending", checks: {} }); };
  const old = kept.head;
  report = await run(kept, [{ head: old, checks: [running("linux")] }, { at: 30, checks: [check("linux", "cancelled")] }]);
  assert.equal(report.state, "moved");
  assert.deepEqual([read().head, read().state], [kept.head, "pending"], "a wait that ends moved leaves the newer head's record alone");
  assert.notEqual(JSON.stringify(read()), before);

  // Records nothing has touched for 14 days go when a new pull request's record is written.
  const folder = path.join(kept.stateRoot, "delivery", "ci");
  const stale = path.join(folder, "stale.json");
  fs.writeFileSync(stale, "{}");
  fs.utimesSync(stale, new Date(Date.now() - 15 * 86_400_000), new Date(Date.now() - 15 * 86_400_000));
  await run(kept, failing);
  assert.ok(fs.existsSync(stale), "rewriting a known record prunes nothing");
  writeCiRecord(kept.stateRoot, REPO, 999, { head: "x", readAt: "", state: "pending", checks: {} });
  assert.ok(!fs.existsSync(stale), "a new record prunes");
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, "a file where the folder should be");
  assert.equal((await run(kept, [{ checks: ALL_GREEN }])).state, "passed", "a record that cannot be written never fails the wait");
  console.log("✓ The wait's record counts heads in a row, keeps to its own head, and is pruned.");
  assert.equal(git(kept.checkout, "status", "--porcelain"), "", "nothing is written in the checkout");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
