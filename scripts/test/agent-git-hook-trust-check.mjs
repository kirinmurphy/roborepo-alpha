#!/usr/bin/env node
// Proves agent Git commands run a repository's own hooks only where the developer trusted the
// repository (`roborepo git trust`), and only from a checkout Git records for it outside the
// temporary folders. Agent push, pull, fetch, checkout and switch can run outside the sandbox, and
// the hooks they fire, with every file those call, live where the agent edits.
//
// Fixtures live under <repo>/.tmp, not the system temp folder: the chain never trusts a checkout
// inside a temporary folder, which is one of the cases below.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DELIVERY_RECORD_FOLDERS } from "../harnesses/delivery-records.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sourceHooks = path.join(repoRoot, "globals/system/git-hooks");
const cli = path.join(repoRoot, "scripts/cli/main.mjs");
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifests/inventory/agent-permissions.json"), "utf8"));

fs.mkdirSync(path.join(repoRoot, ".tmp"), { recursive: true });
const base = fs.realpathSync(fs.mkdtempSync(path.join(repoRoot, ".tmp", "agent-git-hook-trust-")));
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));

// A harness home with the agent Git hooks installed, as `roborepo update` lays it out.
const home = path.join(base, "home");
const harnessHome = path.join(home, ".claude");
const agentHooks = path.join(harnessHome, "git-hooks");
fs.cpSync(sourceHooks, agentHooks, { recursive: true });
const trustFile = path.join(harnessHome, "roborepo-trusted-git-hooks");

const gitConfigGlobal = path.join(base, "gitconfig");
fs.writeFileSync(gitConfigGlobal, "[protocol \"file\"]\n\tallow = always\n");
const humanEnv = {
  PATH: process.env.PATH,
  TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
  HOME: home,
  GIT_CONFIG_GLOBAL: gitConfigGlobal,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  ROBOREPO_STATE_ROOT: path.join(base, "state"),
};
const agentEnvFor = (hooks) => ({ ...humanEnv, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
const agentEnv = agentEnvFor(agentHooks);

function git(cwd, args, env = humanEnv) {
  return spawnSync("git", args, { cwd, encoding: "utf8", env });
}
function gitOk(cwd, args, env = humanEnv) {
  const r = git(cwd, args, env);
  assert.equal(r.status, 0, `git ${args.join(" ")} in ${cwd} failed: ${r.stderr}`);
  return r;
}
function roborepo(args) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, encoding: "utf8", env: humanEnv });
  assert.equal(r.status, 0, `roborepo ${args.join(" ")} failed: ${r.stderr}${r.stdout}`);
  return r.stdout;
}

// The repository under test: every hook it has appends its name to a log, pre-push with the number
// of ref lines Git handed it on standard input. Its hooks sit in a folder its own core.hooksPath
// names (absolute, so a forged checkout that reads its config finds them too); Claude's sandbox
// refuses writes under a checkout's .git/hooks.
const remote = path.join(base, "remote.git");
const repo = path.join(base, "repo");
const repoHooks = path.join(base, "repo-hooks");
const log = path.join(base, "hooks.log");
gitOk(base, ["init", "-q", "--template=", "--bare", "-b", "main", remote]);
gitOk(base, ["init", "-q", "--template=", "-b", "main", repo]);
gitOk(repo, ["config", "core.hooksPath", repoHooks]);
fs.mkdirSync(repoHooks);
const repoHookNames = ["pre-push", "pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-rewrite", "post-checkout", "post-merge"];
for (const name of repoHookNames) {
  const body = name === "pre-push"
    ? `echo "pre-push $(cat | wc -l | tr -d ' ')" >> "${log}"`
    : `echo "${name}" >> "${log}"`;
  fs.writeFileSync(path.join(repoHooks, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}
gitOk(repo, ["commit", "-q", "--allow-empty", "-m", "init"]);
gitOk(repo, ["remote", "add", "origin", remote]);
gitOk(repo, ["push", "-q", "origin", "main"]);
gitOk(repo, ["fetch", "-q", "origin"]);
gitOk(repo, ["remote", "set-head", "origin", "main"]);

// The hooks that ran during fn, in order.
function hooksDuring(fn) {
  fs.writeFileSync(log, "");
  const result = fn();
  return { result, hooks: fs.readFileSync(log, "utf8").split("\n").filter(Boolean) };
}
let pushes = 0;
function agentPush(cwd, env = agentEnv) {
  pushes += 1;
  const branch = `push-${pushes}`;
  gitOk(cwd, ["switch", "-q", "-c", branch], humanEnv);
  gitOk(cwd, ["commit", "-q", "--allow-empty", "--no-verify", "-m", branch], humanEnv);
  return hooksDuring(() => git(cwd, ["push", "-q", "origin", branch], env));
}
const agentCommit = (cwd, env = agentEnv) => hooksDuring(() => gitOk(cwd, ["commit", "-q", "--allow-empty", "-m", "agent"], env));

// Untrusted: hooks an excluded command can fire are skipped, with one line saying so.
assert.ok(!fs.existsSync(trustFile));
{
  const { result, hooks } = agentPush(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!hooks.some((hook) => hook.startsWith("pre-push")), "an untrusted repository's pre-push does not run");
  assert.match(result.stderr, /roborepo: skipped this repository's pre-push hook \(agent Git commands run it outside the sandbox\)\.\nRun `roborepo git trust` to let agents run this repository's hooks\./);
}
{
  const { hooks } = agentCommit(repo);
  assert.deepEqual(hooks, ["pre-commit"], "an untrusted commit runs pre-commit only: commit-msg, prepare-commit-msg and post-commit are skipped");
}
{
  // A pull --rebase replays a local commit onto a new remote one.
  const other = path.join(base, "other");
  gitOk(base, ["clone", "-q", remote, other]);
  gitOk(repo, ["switch", "-q", "-c", "rebase-me", "origin/main"]);
  gitOk(repo, ["branch", "-q", "--set-upstream-to=origin/main"]);
  gitOk(repo, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "local"]);
  gitOk(other, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "remote"]);
  gitOk(other, ["push", "-q", "origin", "main"]);
  const { result, hooks } = hooksDuring(() => git(repo, ["pull", "-q", "--rebase"], agentEnv));
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!hooks.includes("post-commit") && !hooks.includes("post-rewrite") && !hooks.includes("post-checkout"), `pull --rebase skips the untrusted repository's hooks: ${hooks}`);
  gitOk(repo, ["switch", "-q", "main"]);
}
{
  const { result, hooks } = agentPush(repo, humanEnv);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(hooks, ["pre-push 1"], "a developer's own push runs the hook, untrusted");
}

// Trusting.
{
  const out = roborepo(["git", "trust", repo]);
  assert.match(out, /Agents can now run this repository's own Git hooks, and every file they call, outside the sandbox/);
  assert.deepEqual(fs.readFileSync(trustFile, "utf8").split("\n").filter(Boolean), [fs.realpathSync(path.join(repo, ".git"))]);
  assert.match(roborepo(["git", "trusted"]), new RegExp(`^${fs.realpathSync(path.join(repo, ".git")).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
}
{
  const { result, hooks } = agentPush(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(hooks, ["pre-push 1"], "a trusted repository's pre-push runs, with its stdin intact");
  assert.doesNotMatch(result.stderr, /skipped/);
  assert.deepEqual(agentCommit(repo).hooks, ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"], "a trusted commit chains every hook");
  assert.deepEqual(agentPush(repo, humanEnv).hooks, ["pre-push 1"], "a developer's own push runs the hook, trusted");
}

// Linked worktrees share the trust, whichever path form Git records.
{
  const linked = path.join(base, "linked");
  gitOk(repo, ["worktree", "add", "-q", linked, "-b", "linked"]);
  assert.deepEqual(agentPush(linked).hooks, ["pre-push 1"], "a linked worktree (absolute paths) of a trusted repository runs its hooks");
  // worktree.useRelativePaths arrived in Git 2.48; older Git ignores it and records absolute paths.
  const [major, minor] = (/(\d+)\.(\d+)/.exec(gitOk(base, ["version"]).stdout) ?? []).slice(1).map(Number);
  const relative = path.join(base, "linked-relative");
  const r = major > 2 || (major === 2 && minor >= 48)
    ? git(repo, ["-c", "worktree.useRelativePaths=true", "worktree", "add", "-q", relative, "-b", "linked-relative"])
    : { status: 1, stderr: `Git ${major}.${minor} predates worktree.useRelativePaths (2.48)` };
  if (r.status === 0) {
    assert.match(fs.readFileSync(path.join(relative, ".git"), "utf8"), /gitdir: \.\./, "the worktree records a relative path");
    assert.deepEqual(agentPush(relative).hooks, ["pre-push 1"], "a linked worktree (relative paths) of a trusted repository runs its hooks");
  } else {
    console.log(`skipped the relative-path worktree case: this Git cannot add one (${r.stderr.trim()})`);
  }
}

// Forged checkouts claim the trusted repository but are not worktrees Git records for it.
const notRun = (dir, why) => {
  const { hooks } = agentCommit(dir);
  assert.ok(!hooks.includes("commit-msg"), `${why}: its commit-msg must not run (ran: ${hooks})`);
};
{
  const forged = path.join(base, "forged-gitfile");
  fs.mkdirSync(forged);
  fs.writeFileSync(path.join(forged, ".git"), `gitdir: ${path.join(repo, ".git")}\n`);
  notRun(forged, "a folder whose .git file names the trusted .git");
}
{
  const crafted = path.join(base, "crafted-admin");
  const forged = path.join(base, "forged-crafted");
  fs.mkdirSync(crafted);
  fs.mkdirSync(forged);
  fs.writeFileSync(path.join(crafted, "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(crafted, "commondir"), `${path.join(repo, ".git")}\n`);
  fs.writeFileSync(path.join(crafted, "gitdir"), `${path.join(forged, ".git")}\n`);
  fs.writeFileSync(path.join(forged, ".git"), `gitdir: ${crafted}\n`);
  notRun(forged, "a folder whose .git file names a crafted worktrees/<name> folder");
}
{
  const forged = path.join(base, "forged-link");
  fs.mkdirSync(forged);
  fs.symlinkSync(path.join(repo, ".git"), path.join(forged, ".git"));
  notRun(forged, "a folder whose .git is a link to the trusted .git");
  const forgedFile = path.join(base, "forged-link-file");
  fs.mkdirSync(forgedFile);
  fs.symlinkSync(path.join(base, "linked", ".git"), path.join(forgedFile, ".git"));
  notRun(forgedFile, "a folder whose .git is a link to a worktree's .git file");
}
{
  const withNewline = path.join(base, "new\nline");
  gitOk(repo, ["worktree", "add", "-q", withNewline, "-b", "newline"]);
  notRun(withNewline, "a worktree whose top level path holds a newline");
  // Command substitution strips trailing newlines: `<repo>\n` must not read as the recorded `<repo>`.
  const trailing = `${repo}\n`;
  fs.mkdirSync(trailing);
  fs.writeFileSync(path.join(trailing, ".git"), `gitdir: ${path.join(repo, ".git")}\n`);
  notRun(trailing, "a folder named after a recorded worktree plus a trailing newline");
  // `git worktree list` prints the newline-named worktree above unquoted; a forged folder at its
  // first line must not read as recorded.
  const fragment = path.join(base, "new");
  fs.mkdirSync(fragment);
  fs.writeFileSync(path.join(fragment, ".git"), `gitdir: ${path.join(repo, ".git")}\n`);
  notRun(fragment, "a folder at the first line of a recorded worktree path that holds a newline");
}

// A worktree in a folder every session may write is never trusted.
{
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-trust-temp-"));
  try {
    const inTemp = path.join(temp, "wt");
    gitOk(repo, ["worktree", "add", "-q", inTemp, "-b", "in-temp"]);
    notRun(inTemp, "a worktree of a trusted repository inside the system temp folder");
    gitOk(repo, ["worktree", "remove", "--force", inTemp]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// A trusted repository's worktree recorded in a temporary folder, later replaced there by a link to
// a forged checkout outside the temporary folders, is still not recorded.
{
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "roborepo-trust-swap-"));
  try {
    const recordedInTemp = path.join(temp, "wt");
    gitOk(repo, ["worktree", "add", "-q", recordedInTemp, "-b", "swapped"]);
    const forged = path.join(base, "forged-swap");
    fs.mkdirSync(forged);
    fs.writeFileSync(path.join(forged, ".git"), `gitdir: ${path.join(repo, ".git")}\n`);
    fs.rmSync(recordedInTemp, { recursive: true, force: true });
    fs.symlinkSync(forged, recordedInTemp);
    notRun(forged, "a forged checkout a recorded temporary worktree path now links to");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    git(repo, ["worktree", "prune"]);
  }
}

// The chain's fixed list covers every temporaryLocations folder in the manifest and the delivery
// record folders, which sandboxed Claude and Codex shells may write too. A `*` in a manifest
// path stands for one folder name.
const inTemporaryFolder = (target, homeDir) => spawnSync("sh", ["-c", '. "$1/chain.sh"; roborepo_in_temporary_folder "$2" "$3"', "sh", agentHooks, target, homeDir]).status === 0;
for (const location of manifest.temporaryLocations) {
  for (const entry of location.paths) {
    const folder = entry.replace(/^~(?=\/|$)/, home).replaceAll("*", "x");
    assert.ok(inTemporaryFolder(path.join(folder, "repo"), home), `chain.sh covers ${entry} (${location.id})`);
  }
}
for (const folder of DELIVERY_RECORD_FOLDERS) {
  assert.ok(inTemporaryFolder(path.join(folder.replace(/^~(?=\/)/, home), "repo"), home), `chain.sh covers the delivery records in ${folder}`);
}
assert.ok(!inTemporaryFolder(path.join(home, ".roborepo", "repo"), home), "the rest of ~/.roborepo is not temporary");
assert.ok(!inTemporaryFolder(path.join(home, "projects", "repo"), home), "a project folder is not temporary");
{
  // ~/.roborepo/scratch may be a link to another disk: a path under its target is temporary too.
  const linkedHome = path.join(base, "scratch-link-home");
  const elsewhere = path.join(base, "other-disk", "scratch");
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.mkdirSync(path.join(linkedHome, ".roborepo"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(linkedHome, ".roborepo", "scratch"));
  assert.ok(inTemporaryFolder(path.join(fs.realpathSync(elsewhere), "wt"), linkedHome), "a linked scratch folder's real path is temporary");
}

// A linked harness home (~/.claude -> a dotfiles folder) still finds the trust file, and the
// temporary folders under the real home folder, not under the link's target.
{
  const linkHome = path.join(base, "link-home");
  const dotfiles = path.join(base, "dotfiles", "claude");
  fs.mkdirSync(path.dirname(dotfiles), { recursive: true });
  fs.mkdirSync(linkHome);
  fs.cpSync(harnessHome, dotfiles, { recursive: true });
  fs.symlinkSync(dotfiles, path.join(linkHome, ".claude"));
  const linkedEnv = agentEnvFor(path.join(linkHome, ".claude", "git-hooks"));
  assert.deepEqual(agentPush(repo, linkedEnv).hooks, ["pre-push 1"], "the trust file is found through a linked harness home");
  const scratch = path.join(linkHome, ".roborepo", "scratch", "wt");
  fs.mkdirSync(path.dirname(scratch), { recursive: true });
  gitOk(repo, ["worktree", "add", "-q", scratch, "-b", "in-scratch"]);
  const { hooks } = agentCommit(scratch, linkedEnv);
  assert.ok(!hooks.includes("commit-msg"), `a worktree in the real home's scratch folder is not trusted through a linked harness home (ran: ${hooks})`);
}

// A harness home deeper in the home folder (~/.config/opencode/roborepo/git-hooks): `roborepo git
// trust` writes the list beside its hooks, and the real home's scratch folder is still refused.
{
  const nested = path.join(home, ".config", "opencode", "roborepo");
  fs.cpSync(sourceHooks, path.join(nested, "git-hooks"), { recursive: true });
  const nestedEnv = agentEnvFor(path.join(nested, "git-hooks"));
  assert.deepEqual(agentPush(repo, nestedEnv).hooks, [], "a repository trusted before this harness was installed is not trusted there yet");
  roborepo(["git", "trust", repo]);
  assert.ok(fs.existsSync(path.join(nested, "roborepo-trusted-git-hooks")), "the list sits beside the nested hooks folder");
  assert.deepEqual(agentPush(repo, nestedEnv).hooks, ["pre-push 1"], "a trusted repository's hook runs");
  const scratch = path.join(home, ".roborepo", "scratch", "nested-wt");
  fs.mkdirSync(path.dirname(scratch), { recursive: true });
  gitOk(repo, ["worktree", "add", "-q", scratch, "-b", "nested-in-scratch"]);
  const { hooks } = agentCommit(scratch, nestedEnv);
  assert.ok(!hooks.includes("commit-msg"), `a worktree in the home's scratch folder is not trusted from a nested harness home (ran: ${hooks})`);
}

// Untrusting.
{
  assert.match(roborepo(["git", "untrust", repo]), /No longer trusted/);
  assert.ok(!fs.existsSync(trustFile), "the last untrust removes the trust file");
  const { result, hooks } = agentPush(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(hooks, [], "after untrust the pre-push does not run");
  assert.match(roborepo(["git", "trusted"]), /No repository is trusted/);
}

console.log("agent-git-hook-trust-check passed: trust gates the repository's hooks for agent Git commands only");
