import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolateGitConfig } from "./lib/git-config.mjs";
import { shellQuote } from "../harnesses/shell-quote.mjs";

// These fixtures use a local bare repository as their remote, which RoboRepo's own Git transfers
// refuse outside a check.
process.env.ROBOREPO_ALLOW_LOCAL_GIT_REMOTES = "1";

// `roborepo delivery update-main` runs from a linked worktree and fast-forwards the primary
// checkout's main. Each case builds a fresh remote, primary checkout, and linked worktree.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-update-main-")));
const cli = fileURLToPath(new URL("../cli/main.mjs", import.meta.url));
isolateGitConfig(root);
const AFTER_MERGE = /\nNext, if a pull request just merged, alone in its shell call: roborepo delivery post-merge --branch <name> \(when a plan owns it, --plan <id> instead of --branch <name>\)\n$/;
const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

try {
  // Fast-forward from the linked worktree, with the text and JSON reports.
  let fixture = setup("ff");
  const merged = advanceRemote(fixture);
  let result = updateMain(fixture.worktree);
  let report;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Fast-forwarded main in .* from ${fixture.initial.slice(0, 12)} to ${merged.slice(0, 12)} \\(origin/main\\)`));
  assert.match(result.stdout, AFTER_MERGE, "an update names the command that follows a merge");
  result = updateMain(fixture.worktree);
  assert.match(result.stdout, /^main in .* is already up to date/);
  assert.match(result.stdout, AFTER_MERGE, "so does a run that found nothing to update");
  assert.equal(git(fixture.primary, "rev-parse", "main"), merged);
  assert.equal(git(fixture.primary, "status", "--porcelain"), "", "the primary checkout's files follow main");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stderr);
  const upToDate = JSON.parse(result.stdout);
  assert.equal(upToDate.status, "up-to-date");
  assert.equal(upToDate.checkout, fixture.primary);
  assert.equal(upToDate.before, merged);
  assert.equal(upToDate.after, merged);
  const next = advanceRemote(fixture);
  result = updateMain(fixture.worktree, ["--json"]);
  assert.deepEqual(pick(JSON.parse(result.stdout)), { ok: true, status: "updated", before: merged, after: next, branch: "main", upstream: "origin/main" });
  console.log("✓ update-main fast-forwarded the primary checkout's main from a linked worktree and reported old and new commits.");

  // Without refs/remotes/origin/HEAD the default branch is asked of the remote.
  fixture = setup("no-remote-head");
  git(fixture.primary, "remote", "set-head", "origin", "--delete");
  const landed = advanceRemote(fixture);
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(JSON.parse(result.stdout).after, landed);
  console.log("✓ update-main read the default branch from the remote when origin/HEAD was unset.");

  // A primary checkout path holding a newline is read whole.
  fixture = setup("line\nbreak");
  const whole = advanceRemote(fixture);
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(JSON.parse(result.stdout).checkout, fixture.primary);
  assert.equal(git(fixture.primary, "rev-parse", "main"), whole);
  console.log("✓ update-main read a primary checkout path that holds a newline.");

  // The remote renamed its default branch (to a name with `+`) while keeping main: the stale local
  // origin/HEAD still says main, but the remote's answer wins, so release+stable is the branch
  // updated, and main, which the primary checkout has checked out, is not touched.
  fixture = setup("renamed-default");
  const renamed = advanceRemote(fixture);
  git(fixture.seed, "push", "origin", "main:release+stable");
  git(fixture.remote, "symbolic-ref", "HEAD", "refs/heads/release+stable");
  assert.equal(git(fixture.primary, "symbolic-ref", "refs/remotes/origin/HEAD"), "refs/remotes/origin/main");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  report = JSON.parse(result.stdout);
  assert.equal(report.branch, "release+stable");
  assert.equal(git(fixture.primary, "rev-parse", "refs/heads/release+stable"), renamed);
  assertUnchanged(fixture, "main");
  console.log("✓ update-main asked the remote for its default branch and accepted a name with +.");

  // --base names a branch other than the remote's default.
  fixture = setup("base");
  git(fixture.seed, "switch", "-c", "release");
  fs.appendFileSync(path.join(fixture.seed, "file.txt"), "release\n");
  git(fixture.seed, "add", "file.txt");
  git(fixture.seed, ...author, "commit", "-m", "Release");
  git(fixture.seed, "push", "origin", "release");
  const release = git(fixture.seed, "rev-parse", "HEAD");
  result = updateMain(fixture.worktree, ["--base", "release", "--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.deepEqual(pick(JSON.parse(result.stdout)), { ok: true, status: "updated", before: null, after: release, branch: "release", upstream: "origin/release" });
  assertUnchanged(fixture, "main");
  assert.match(updateMain(fixture.worktree, ["--base", "release"]).stdout, /: roborepo delivery post-merge --branch <name> --base release \(when a plan owns it, --plan <id> instead of --branch <name>\)\n$/, "the next command checks the same base");
  for (const args of [["--base"], ["--base", "-x"], ["--base", "a", "--base", "b"]]) {
    result = updateMain(fixture.worktree, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: roborepo delivery update-main/);
  }
  result = updateMain(fixture.worktree, ["--base", "bad..name"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Not a valid branch name/);
  console.log("✓ update-main updated the branch --base named and refused a bad --base.");

  // An ignored local file the incoming commit now tracks is kept, and the update is refused.
  fixture = setup("ignored");
  fs.appendFileSync(path.join(fixture.primary, ".git", "info", "exclude"), "local.env\n");
  fs.writeFileSync(path.join(fixture.primary, "local.env"), "mine\n");
  fs.writeFileSync(path.join(fixture.seed, "local.env"), "theirs\n");
  git(fixture.seed, "add", "local.env");
  git(fixture.seed, ...author, "commit", "-m", "Track local.env");
  git(fixture.seed, "push", "origin", "main");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 1, result.stdout || result.stderr);
  report = JSON.parse(result.stdout);
  assert.match(report.reason, /Git refused the fast-forward/);
  assert.equal(report.command, `git -C ${shellQuote(fixture.primary)} status --ignored --short`);
  assert.equal(fs.readFileSync(path.join(fixture.primary, "local.env"), "utf8"), "mine\n");
  assertUnchanged(fixture, "main");
  console.log("✓ update-main refused to overwrite an ignored local file and changed nothing.");

  // Another branch checked out in the primary checkout: main moves through `fetch main:main`, and
  // the checked-out branch and its files stay as they were.
  fixture = setup("branch");
  const fetched = advanceRemote(fixture);
  git(fixture.primary, "switch", "-c", "topic");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.deepEqual(pick(JSON.parse(result.stdout)), { ok: true, status: "updated", before: fixture.initial, after: fetched, branch: "main", upstream: "origin/main" });
  assert.equal(git(fixture.primary, "symbolic-ref", "--short", "HEAD"), "topic");
  assert.equal(git(fixture.primary, "rev-parse", "topic"), fixture.initial);
  assert.equal(fs.readFileSync(path.join(fixture.primary, "file.txt"), "utf8"), "initial\n");
  console.log("✓ update-main updated main through fetch main:main while the primary checkout had another branch out.");

  // Another worktree has main checked out: the fast-forward runs in that worktree.
  fixture = setup("main-elsewhere");
  const elsewhere = advanceRemote(fixture);
  git(fixture.primary, "switch", "-c", "topic");
  git(fixture.worktree, "switch", "main");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  report = JSON.parse(result.stdout);
  assert.deepEqual(pick(report), { ok: true, status: "updated", before: fixture.initial, after: elsewhere, branch: "main", upstream: "origin/main" });
  assert.equal(report.updatedIn, fs.realpathSync(fixture.worktree));
  assert.equal(fs.readFileSync(path.join(fixture.worktree, "file.txt"), "utf8"), "initial\nmerged\n");
  assert.equal(git(fixture.primary, "symbolic-ref", "--short", "HEAD"), "topic");
  assert.equal(git(fixture.primary, "rev-parse", "topic"), fixture.initial);
  console.log("✓ update-main fast-forwarded main in the worktree that had it checked out.");

  // A local edit in that worktree is in the way: Git refuses there, and nothing changes.
  fixture = setup("main-elsewhere-blocked");
  advanceRemote(fixture);
  git(fixture.primary, "switch", "-c", "topic");
  git(fixture.worktree, "switch", "main");
  fs.appendFileSync(path.join(fixture.worktree, "file.txt"), "local edit\n");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 1);
  report = JSON.parse(result.stdout);
  assert.equal(report.status, "refused");
  assert.match(report.reason, /Git refused the fast-forward in /);
  assert.equal(report.command, `git -C ${shellQuote(fs.realpathSync(fixture.worktree))} status --ignored --short`);
  assertUnchanged(fixture, "topic");
  console.log("✓ update-main reported Git's refusal from the worktree that had main checked out.");

  // The worktree that has main checked out sits at a path holding a newline: it is still found whole.
  if (process.platform !== "win32") {
    fixture = setup("main-newline-path");
    const newlineTip = advanceRemote(fixture);
    git(fixture.primary, "switch", "-c", "topic");
    const odd = path.join(path.dirname(fixture.worktree), "odd\nname");
    git(fixture.primary, "worktree", "add", odd, "main");
    result = updateMain(fixture.worktree, ["--json"]);
    assert.equal(result.status, 0, result.stdout || result.stderr);
    report = JSON.parse(result.stdout);
    assert.deepEqual(pick(report), { ok: true, status: "updated", before: fixture.initial, after: newlineTip, branch: "main", upstream: "origin/main" });
    assert.equal(report.updatedIn, fs.realpathSync(odd));
    assert.equal(fs.readFileSync(path.join(odd, "file.txt"), "utf8"), "initial\nmerged\n");
    console.log("✓ update-main found and fast-forwarded main in a worktree whose path holds a newline.");
  }

  // An untracked file the fast-forward does not touch is kept and main is updated; a modified file
  // the incoming commit changes makes Git refuse.
  fixture = setup("dirty-untracked");
  const past = advanceRemote(fixture);
  fs.writeFileSync(path.join(fixture.primary, "notes.txt"), "scratch\n");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  assert.equal(git(fixture.primary, "rev-parse", "main"), past);
  assert.equal(fs.readFileSync(path.join(fixture.primary, "notes.txt"), "utf8"), "scratch\n");
  fixture = setup("dirty-modified");
  advanceRemote(fixture);
  fs.appendFileSync(path.join(fixture.primary, "file.txt"), "local edit\n");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 1);
  report = JSON.parse(result.stdout);
  assert.match(report.reason, /Git refused the fast-forward/);
  assert.match(fs.readFileSync(path.join(fixture.primary, "file.txt"), "utf8"), /local edit/);
  assertUnchanged(fixture, "main");
  console.log("✓ update-main kept an untracked file it did not touch, and Git refused over a modified one.");

  // Local main diverged from origin/main.
  fixture = setup("diverged");
  advanceRemote(fixture);
  fs.appendFileSync(path.join(fixture.primary, "file.txt"), "local commit\n");
  git(fixture.primary, "add", "file.txt");
  git(fixture.primary, ...author, "commit", "-m", "Local only");
  const local = git(fixture.primary, "rev-parse", "main");
  result = updateMain(fixture.worktree, ["--json"]);
  assert.equal(result.status, 1);
  report = JSON.parse(result.stdout);
  assert.match(report.reason, /diverged from origin\/main/);
  assert.equal(report.command, `git -C ${shellQuote(fixture.primary)} log --oneline --left-right main...origin/main`);
  assert.equal(git(fixture.primary, "rev-parse", "main"), local);
  result = updateMain(fixture.worktree);
  assert.match(result.stdout + result.stderr, /Refused: .*diverged from origin\/main/);
  assert.doesNotMatch(result.stdout + result.stderr, /post-merge/, "a refusal names no command that needs the update");
  console.log("✓ update-main refused a diverged main and changed nothing.");

  // Arguments: an option-like remote and extra arguments are refused before any Git call.
  result = updateMain(fixture.worktree, ["--force"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: roborepo delivery update-main/);
  result = updateMain(fixture.worktree, ["origin", "main"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: roborepo delivery update-main/);
  console.log("✓ update-main refused unexpected arguments.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

function setup(name) {
  const dir = path.join(root, name);
  const remote = path.join(dir, "remote.git");
  const seed = path.join(dir, "seed");
  const primary = path.join(dir, "primary");
  const worktree = path.join(dir, "worktree");
  fs.mkdirSync(dir);
  git(dir, "init", "--bare", "-b", "main", remote);
  git(dir, "clone", remote, seed);
  fs.writeFileSync(path.join(seed, "file.txt"), "initial\n");
  git(seed, "add", "file.txt");
  git(seed, ...author, "commit", "-m", "Initial");
  git(seed, "push", "origin", "main");
  git(dir, "clone", remote, primary);
  git(primary, "worktree", "add", "-b", "feature", worktree);
  return { remote, seed, primary, worktree, initial: git(primary, "rev-parse", "main") };
}

// A merged pull request lands on the remote's main.
function advanceRemote(fixture) {
  fs.appendFileSync(path.join(fixture.seed, "file.txt"), "merged\n");
  git(fixture.seed, "add", "file.txt");
  git(fixture.seed, ...author, "commit", "-m", "Merged pull request");
  git(fixture.seed, "push", "origin", "main");
  return git(fixture.seed, "rev-parse", "HEAD");
}

function assertUnchanged(fixture, branch) {
  assert.equal(git(fixture.primary, "rev-parse", "main"), fixture.initial);
  assert.equal(git(fixture.primary, "symbolic-ref", "--short", "HEAD"), branch);
}

function pick(report) {
  const { ok, status, before, after, branch, upstream } = report;
  return { ok, status, before, after, branch, upstream };
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function updateMain(cwd, args = []) {
  return spawnSync(process.execPath, [cli, "delivery", "update-main", ...args], { cwd, encoding: "utf8" });
}
